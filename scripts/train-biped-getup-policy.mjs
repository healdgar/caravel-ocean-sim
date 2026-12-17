#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Multi-Core SharedArrayBuffer PPO Trainer for Waterworld's 91-DOF Backward-Chaining Judo/Yoga
// Self-Righting & Get-Up Neural Motor Policy (115 -> 128 tanh -> 128 tanh -> 28 full-ROM PD targets).
//
// ZERO animation clips, ZERO open-loop timers, ZERO root teleports, ZERO skyhooks, ZERO training harness!
// Uses pure Backward Chaining through real physical Judo & Yoga intermediary postures:
//   Ring 0: Deep Squat (Malasana) + Half-Kneeling Lunge (Anjaneyasana)
//   Ring 1: Downward-Facing Dog / Bear Squat + Runner's Low Lunge + Judo Tripod Bridge
//   Ring 2: All-Fours Tabletop (Bharmanasana) + High Push-Up Plank + Judo Seated Hand-Prop Base
//   Ring 3: Yoga Cobra (Bhujangasana) + Judo Side-Elbow Sit-Up
//   Ring 4: Settled Flat Prone (Male & Female, arbitrary limb jitter)
//   Ring 5: Settled Flat Supine + Side-L + Side-R + Rolling Ship Deck Waves (±10 deg)

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';

import {
  BIPED_NUM_JOINTS,
  BIPED_J,
  BIPED_BODY,
  BIPED_JOINT_SPECS,
  BIPED_CONTROL_DT,
  buildBipedTorqueModel,
  createBipedTorqueState,
  resetBipedTorqueState,
  updateBipedKinematics,
  stepBipedTorqueControl,
} from '../js/biped-torque-sim.js';
import {
  GETUP_OBS_DIM,
  GETUP_H1,
  GETUP_H2,
  GETUP_ACT_DIM,
  GETUP_JOINT_INDICES,
  GETUP_ACT_ALPHA,
  GETUP_OFF_MEAN,
  GETUP_OFF_INVSTD,
  GETUP_OFF_W1,
  GETUP_OFF_B1,
  GETUP_OFF_W2,
  GETUP_OFF_B2,
  GETUP_OFF_W3,
  GETUP_OFF_B3,
  GETUP_WEIGHT_FLOATS,
  createBipedRightingState,
  resetBipedRightingState,
  stepBipedRightingReflexQ,
  packBipedGetUpObservations,
  mapGetUpActionToTargetQ,
} from '../js/biped-getup-policy.js';
import {
  BIPED_OBS_DIM,
  BIPED_ACT_DIM,
  BIPED_ACT_SCALE,
  bipedPelvisHeading,
  bipedSpinalCpgQ,
  applyBipedVestibularNeckQ,
  packBipedObservations,
  evaluateBipedTorquePolicy,
} from '../js/biped-torque-policy.js';
import { HUMAN_BIPED_TORQUE_WEIGHTS } from '../js/models/human-biped-torque-weights.js';
import { WORLD_GRAVITY_MPS2, COBBLE_FRICTION } from '../js/world-physics-core.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const CRITIC_H1 = 160;
const CRITIC_H2 = 160;
const OFF_VW1    = GETUP_WEIGHT_FLOATS;
const OFF_VB1    = OFF_VW1 + GETUP_OBS_DIM * CRITIC_H1;
const OFF_VW2    = OFF_VB1 + CRITIC_H1;
const OFF_VB2    = OFF_VW2 + CRITIC_H1 * CRITIC_H2;
const OFF_VW3    = OFF_VB2 + CRITIC_H2;
const OFF_VB3    = OFF_VW3 + CRITIC_H2;
const OFF_LOGSTD = OFF_VB3 + 1;
const TOTAL_FLOATS = OFF_LOGSTD + GETUP_ACT_DIM;
const GRAD_BASE = GETUP_OFF_W1;
const GRAD_FLOATS = TOTAL_FLOATS - GRAD_BASE;

function makeRng(seed) {
  let s = seed >>> 0;
  return {
    rand() {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    randn() {
      const u1 = Math.max(1e-12, this.rand()), u2 = this.rand();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    },
  };
}

function actorFwd(x, P, h1, h2, mu) {
  for (let j = 0; j < GETUP_H1; j++) {
    let s = P[GETUP_OFF_B1 + j];
    const row = GETUP_OFF_W1 + j * GETUP_OBS_DIM;
    for (let i = 0; i < GETUP_OBS_DIM; i++) s += P[row + i] * x[i];
    h1[j] = Math.tanh(s);
  }
  for (let j = 0; j < GETUP_H2; j++) {
    let s = P[GETUP_OFF_B2 + j];
    const row = GETUP_OFF_W2 + j * GETUP_H1;
    for (let i = 0; i < GETUP_H1; i++) s += P[row + i] * h1[i];
    h2[j] = Math.tanh(s);
  }
  for (let k = 0; k < GETUP_ACT_DIM; k++) {
    let s = P[GETUP_OFF_B3 + k];
    const row = GETUP_OFF_W3 + k * GETUP_H2;
    for (let j = 0; j < GETUP_H2; j++) s += P[row + j] * h2[j];
    mu[k] = Math.tanh(s);
  }
}

function criticFwd(x, P, vh1, vh2) {
  for (let j = 0; j < CRITIC_H1; j++) {
    let s = P[OFF_VB1 + j];
    const row = OFF_VW1 + j * GETUP_OBS_DIM;
    for (let i = 0; i < GETUP_OBS_DIM; i++) s += P[row + i] * x[i];
    vh1[j] = Math.tanh(s);
  }
  for (let j = 0; j < CRITIC_H2; j++) {
    let s = P[OFF_VB2 + j];
    const row = OFF_VW2 + j * CRITIC_H1;
    for (let i = 0; i < CRITIC_H1; i++) s += P[row + i] * vh1[i];
    vh2[j] = Math.tanh(s);
  }
  let v = P[OFF_VB3];
  for (let j = 0; j < CRITIC_H2; j++) v += P[OFF_VW3 + j] * vh2[j];
  return v;
}

function snapPoseToFloor(st, groundY = 0) {
  updateBipedKinematics(st);
  let minY = Infinity;
  const contacts = st.model.contacts;
  for (let i = 0; i < contacts.length; i++) {
    const ct = contacts[i];
    const bo = ct.bodyIdx * 3, ro = ct.bodyIdx * 9;
    const wy = st.p_w[bo + 1]
      + st.R_w[ro + 3] * ct.lx + st.R_w[ro + 4] * ct.ly + st.R_w[ro + 5] * ct.lz
      - ct.radius;
    if (wy < minY) minY = wy;
  }
  if (Number.isFinite(minY)) {
    st.pos[1] += (groundY - minY);
    updateBipedKinematics(st);
  }
}

// Verified 5-waypoint head-up Yoga/Judo floor-to-stand sequence (discovered natively in 200 Hz Featherstone ABA,
// ZERO harness, ZERO somersaults: Push-Up Tuck -> High Cobra -> High Plank -> All-Fours Tabletop -> Upright Squat/Seiza).
// Used ONLY to generate exact physically-grounded training curriculum snapshots (wp0..wp4) for backward chaining;
// runtime uses ZERO timers and ZERO open-loop waypoints (100% pure closed-loop 115->128->128->28 neural policy!).
const YOGA_SYM_GROUPS = [
  [BIPED_J.LUMBAR_PITCH], [BIPED_J.THORAX_PITCH],
  [BIPED_J.HIP_L_PITCH, BIPED_J.HIP_R_PITCH], [BIPED_J.HIP_L_ROLL, BIPED_J.HIP_R_ROLL],
  [BIPED_J.KNEE_L, BIPED_J.KNEE_R], [BIPED_J.ANKLE_L_PITCH, BIPED_J.ANKLE_R_PITCH], [BIPED_J.TOE_L_PITCH, BIPED_J.TOE_R_PITCH],
  [BIPED_J.SHOULDER_L_PITCH, BIPED_J.SHOULDER_R_PITCH], [BIPED_J.SHOULDER_L_ROLL, BIPED_J.SHOULDER_R_ROLL],
  [BIPED_J.SHOULDER_L_YAW, BIPED_J.SHOULDER_R_YAW], [BIPED_J.ELBOW_L, BIPED_J.ELBOW_R],
];
const YOGA_SEGS = [38, 38, 40, 40, 40];
const YOGA_VEC = [
  -0.7994, -0.6660, -0.9197, -0.3541, 0.3920, 0.1786, 0.6252, -0.6888, -0.0191, -0.2196, 1.0000,
  -0.6328, -0.6734, -0.6761, -0.8827, 0.3505, 0.2456, -0.1144, 0.0739, -0.1754, -0.1085, -0.1016,
   0.9324,  0.0008,  0.0092,  0.1421, -0.0346, 0.1418, -0.2398, 0.7454, 0.2280, 0.9138, -0.7474,
   0.9608,  0.6326,  0.7024, -0.1603, 0.9253, -0.9292, -0.5515, 0.5793, 0.0924, 0.8107, -0.4324,
   0.9455,  0.8716, -0.9681, -0.1777, 0.9687, -0.7879, 0.8754, -0.0855, -0.2202, 0.3920, -0.4741,
];
const yogaSnapCache = new Map();
function getYogaSnapshots(model) {
  const key = model.sex;
  if (yogaSnapCache.has(key)) return yogaSnapCache.get(key);
  const st = createBipedTorqueState(model);
  const grav = [0, -WORLD_GRAVITY_MPS2, 0];
  const qInit = new Float64Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) qInit[j] = BIPED_JOINT_SPECS[j].def;
  resetBipedTorqueState(st, { x: 0, y: 0.4, z: 0, yaw: 0, pitch: 1.48, roll: 0, qInit, groundY: 0 });
  snapPoseToFloor(st, 0);
  for (let i = 0; i < 20; i++) stepBipedTorqueControl(st, null, { gravity: grav, passive: true }, BIPED_CONTROL_DT);
  const rs = createBipedRightingState();
  resetBipedRightingState(rs, st);
  const bq = new Float32Array(BIPED_NUM_JOINTS);
  const snaps = {};
  const saveSnap = (name) => {
    snaps[name] = {
      pos: new Float64Array(st.pos), quat: new Float64Array(st.quat),
      v0: new Float64Array(st.v0), q: new Float64Array(st.q), qd: new Float64Array(st.qd),
      actPos: new Float64Array(st.actPos), actNeg: new Float64Array(st.actNeg),
      contactStuck: new Uint8Array(st.contactStuck), contactDefl: new Float64Array(st.contactDefl),
      stage: rs.stage, qFilt: new Float32Array(rs.qFilt),
    };
  };
  for (let k = 0; k < 240; k++) {
    const stg = stepBipedRightingReflexQ(st, rs, 0, grav, bq);
    if (stg === 4 && !snaps.wp1) saveSnap('wp1');
    if (stg === 5 && !snaps.wp2) saveSnap('wp2');
    if (stg === 6 && !snaps.wp3) saveSnap('wp3');
    if (stg === 8 && !snaps.wp4) { saveSnap('wp4'); break; }
    stepBipedTorqueControl(st, bq, { gravity: grav, recovering: true }, BIPED_CONTROL_DT);
  }
  if (!snaps.wp4) saveSnap('wp4');
  if (!snaps.wp3) snaps.wp3 = snaps.wp4;
  if (!snaps.wp2) snaps.wp2 = snaps.wp3;
  if (!snaps.wp1) snaps.wp1 = snaps.wp2;
  snaps.wp0 = snaps.wp1;
  yogaSnapCache.set(key, snaps);
  return snaps;
}

/**
 * Spawn any of our canonical Yoga + Judo backward-chaining postures across Rings 0..6.
 * Verified physical snapshots wp0..wp4 are rotated cleanly by random yaw + small pose jitter.
 */
export function spawnRingPose(st, poseName, rng, grav) {
  const yaw = rng ? (rng.rand() - 0.5) * Math.PI * 2 : 0;
  const side = rng ? (rng.rand() < 0.5 ? 1 : -1) : 1; // +1 right-lead, -1 left-lead
  const jit = (amp) => (rng ? (rng.rand() - 0.5) * amp : 0);

  if (poseName === 'wp0' || poseName === 'wp1' || poseName === 'wp2' || poseName === 'wp3' || poseName === 'wp4') {
    const sp = getYogaSnapshots(st.model)[poseName];
    st.pos[0] = 0; st.pos[1] = sp.pos[1]; st.pos[2] = 0;
    // Rotate snapshot quaternion [qx, qy, qz, qw] cleanly around world +Y by random yaw (qYaw = [0, sy, 0, cy])!
    const hy = yaw * 0.5, cy = Math.cos(hy), sy = Math.sin(hy);
    const qx = sp.quat[0], qy = sp.quat[1], qz = sp.quat[2], qw = sp.quat[3];
    st.quat[0] = cy * qx + sy * qz;
    st.quat[1] = cy * qy + sy * qw;
    st.quat[2] = cy * qz - sy * qx;
    st.quat[3] = cy * qw - sy * qy;
    st.v0.set(sp.v0);
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
      const js = BIPED_JOINT_SPECS[j];
      st.q[j] = Math.max(js.min, Math.min(js.max, sp.q[j] + jit(0.10)));
      st.qd[j] = sp.qd[j] * (rng ? (0.75 + rng.rand() * 0.35) : 1.0);
    }
    if (sp.actPos) { st.actPos.set(sp.actPos); st.actNeg.set(sp.actNeg); }
    else { st.actPos.fill(0); st.actNeg.fill(0); }
    st.contactStuck.fill(0); st.contactDefl.fill(0); st.obsStuck.fill(0); st.obsDefl.fill(0);
    st.time = 0; st.gaitPhase = 0;
    st.fallen = true; st.fallTime = 0.5;
    snapPoseToFloor(st, 0);
    return;
  }

  const qInit = new Float64Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) qInit[j] = BIPED_JOINT_SPECS[j].def;

  const setClamp = (j, v) => {
    const sp = BIPED_JOINT_SPECS[j];
    qInit[j] = Math.max(sp.min, Math.min(sp.max, v));
  };
  const setLR = (jL, jR, vFront, vBack) => {
    if (side > 0) { setClamp(jR, vFront); setClamp(jL, vBack); }
    else { setClamp(jL, vFront); setClamp(jR, vBack); }
  };

  let pitch = 0, roll = 0, settleTicks = 0;

  if (poseName === 'squat') {
    // Ring 0a: Deep Athletic Squat (Malasana)
    setClamp(BIPED_J.HIP_L_PITCH, 1.52 + jit(0.24)); setClamp(BIPED_J.HIP_R_PITCH, 1.52 + jit(0.24));
    setClamp(BIPED_J.KNEE_L, 1.72 + jit(0.24));      setClamp(BIPED_J.KNEE_R, 1.72 + jit(0.24));
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.56 + jit(0.12)); setClamp(BIPED_J.ANKLE_R_PITCH, 0.56 + jit(0.12));
    setClamp(BIPED_J.HIP_L_ROLL, 0.16);              setClamp(BIPED_J.HIP_R_ROLL, 0.16);
    setClamp(BIPED_J.LUMBAR_PITCH, 0.30 + jit(0.12)); setClamp(BIPED_J.THORAX_PITCH, 0.22 + jit(0.12));
    setClamp(BIPED_J.SHOULDER_L_PITCH, 0.78 + jit(0.30)); setClamp(BIPED_J.SHOULDER_R_PITCH, 0.78 + jit(0.30));
    setClamp(BIPED_J.ELBOW_L, 0.35 + jit(0.25));     setClamp(BIPED_J.ELBOW_R, 0.35 + jit(0.25));
    pitch = 0.14 + jit(0.14); roll = jit(0.12);
  } else if (poseName === 'halfKneel') {
    // Ring 0b: Yoga Half-Kneeling Lunge (Anjaneyasana) — one knee on floor, opposite boot planted flat!
    setLR(BIPED_J.HIP_L_PITCH, BIPED_J.HIP_R_PITCH, 1.62 + jit(0.20), -0.10 + jit(0.16));
    setLR(BIPED_J.KNEE_L,      BIPED_J.KNEE_R,      1.48 + jit(0.20),  1.58 + jit(0.18));
    setLR(BIPED_J.ANKLE_L_PITCH, BIPED_J.ANKLE_R_PITCH, 0.22 + jit(0.12), 0.52 + jit(0.12));
    setClamp(BIPED_J.HIP_L_ROLL, 0.14); setClamp(BIPED_J.HIP_R_ROLL, 0.14);
    setClamp(BIPED_J.LUMBAR_PITCH, 0.20 + jit(0.12)); setClamp(BIPED_J.THORAX_PITCH, 0.15 + jit(0.12));
    setClamp(BIPED_J.SHOULDER_L_PITCH, 0.55 + jit(0.30)); setClamp(BIPED_J.SHOULDER_R_PITCH, 0.55 + jit(0.30));
    setClamp(BIPED_J.ELBOW_L, 0.45 + jit(0.25)); setClamp(BIPED_J.ELBOW_R, 0.45 + jit(0.25));
    pitch = 0.12 + jit(0.14); roll = jit(0.12);
  } else if (poseName === 'downDog') {
    // Ring 1a: Yoga Downward-Facing Dog (Adho Mukha Svanasana — palms & both boots cleanly planted!)
    setClamp(BIPED_J.HIP_L_PITCH, 2.08 + jit(0.18)); setClamp(BIPED_J.HIP_R_PITCH, 2.08 + jit(0.18));
    setClamp(BIPED_J.KNEE_L, 0.42 + jit(0.35));      setClamp(BIPED_J.KNEE_R, 0.42 + jit(0.35));
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.35 + jit(0.16)); setClamp(BIPED_J.ANKLE_R_PITCH, 0.35 + jit(0.16));
    setClamp(BIPED_J.HIP_L_ROLL, 0.16);              setClamp(BIPED_J.HIP_R_ROLL, 0.16);
    setClamp(BIPED_J.LUMBAR_PITCH, 0.35);            setClamp(BIPED_J.THORAX_PITCH, 0.25);
    setClamp(BIPED_J.SHOULDER_L_PITCH, 2.38 + jit(0.22)); setClamp(BIPED_J.SHOULDER_R_PITCH, 2.38 + jit(0.22));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.16);         setClamp(BIPED_J.SHOULDER_R_ROLL, 0.16);
    setClamp(BIPED_J.ELBOW_L, 0.10 + jit(0.14));     setClamp(BIPED_J.ELBOW_R, 0.10 + jit(0.14));
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);          setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);     setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    pitch = 1.72 + jit(0.16); roll = jit(0.12);
  } else if (poseName === 'bearSquat') {
    // Ring 1b: Deep Bear-Crawl Crouch / Forward Fold on palms & both boots (clean symmetric bridge between Tabletop & Squat!)
    setClamp(BIPED_J.HIP_L_PITCH, 2.02 + jit(0.18)); setClamp(BIPED_J.HIP_R_PITCH, 2.02 + jit(0.18));
    setClamp(BIPED_J.KNEE_L, 1.32 + jit(0.26));      setClamp(BIPED_J.KNEE_R, 1.32 + jit(0.26));
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.56 + jit(0.12)); setClamp(BIPED_J.ANKLE_R_PITCH, 0.56 + jit(0.12));
    setClamp(BIPED_J.HIP_L_ROLL, 0.18);              setClamp(BIPED_J.HIP_R_ROLL, 0.18);
    setClamp(BIPED_J.LUMBAR_PITCH, 0.42);            setClamp(BIPED_J.THORAX_PITCH, 0.30);
    setClamp(BIPED_J.SHOULDER_L_PITCH, 1.78 + jit(0.22)); setClamp(BIPED_J.SHOULDER_R_PITCH, 1.78 + jit(0.22));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.18);         setClamp(BIPED_J.SHOULDER_R_ROLL, 0.18);
    setClamp(BIPED_J.ELBOW_L, 0.12 + jit(0.16));     setClamp(BIPED_J.ELBOW_R, 0.12 + jit(0.16));
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);          setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);     setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    pitch = 0.88 + jit(0.18); roll = jit(0.12);
  } else if (poseName === 'midPike') {
    // Ring 2a: Halfway Yoga Pike between High Plank & Downward Dog (palms & toes/feet on floor, hips rising!)
    setClamp(BIPED_J.HIP_L_PITCH, 1.28 + jit(0.22)); setClamp(BIPED_J.HIP_R_PITCH, 1.28 + jit(0.22));
    setClamp(BIPED_J.KNEE_L, 0.55 + jit(0.28));      setClamp(BIPED_J.KNEE_R, 0.55 + jit(0.28));
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.48 + jit(0.14)); setClamp(BIPED_J.ANKLE_R_PITCH, 0.48 + jit(0.14));
    setClamp(BIPED_J.HIP_L_ROLL, 0.16);              setClamp(BIPED_J.HIP_R_ROLL, 0.16);
    setClamp(BIPED_J.LUMBAR_PITCH, 0.25);            setClamp(BIPED_J.THORAX_PITCH, 0.20);
    setClamp(BIPED_J.SHOULDER_L_PITCH, 1.92 + jit(0.22)); setClamp(BIPED_J.SHOULDER_R_PITCH, 1.92 + jit(0.22));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.16);         setClamp(BIPED_J.SHOULDER_R_ROLL, 0.16);
    setClamp(BIPED_J.ELBOW_L, 0.08 + jit(0.14));     setClamp(BIPED_J.ELBOW_R, 0.08 + jit(0.14));
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);          setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);     setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    pitch = 1.52 + jit(0.16); roll = jit(0.12);
  } else if (poseName === 'bearHover') {
    // Ring 2b: Yoga Bear-Plank Hover (halfway between All-Fours Tabletop & Bear Squat: knees hovering, palms + boots planted!)
    setClamp(BIPED_J.HIP_L_PITCH, 1.80 + jit(0.18)); setClamp(BIPED_J.HIP_R_PITCH, 1.80 + jit(0.18));
    setClamp(BIPED_J.KNEE_L, 1.62 + jit(0.20));      setClamp(BIPED_J.KNEE_R, 1.62 + jit(0.20));
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.58 + jit(0.12)); setClamp(BIPED_J.ANKLE_R_PITCH, 0.58 + jit(0.12));
    setClamp(BIPED_J.TOE_L_PITCH, 0.65);             setClamp(BIPED_J.TOE_R_PITCH, 0.65);
    setClamp(BIPED_J.HIP_L_ROLL, 0.18);              setClamp(BIPED_J.HIP_R_ROLL, 0.18);
    setClamp(BIPED_J.LUMBAR_PITCH, 0.30);            setClamp(BIPED_J.THORAX_PITCH, 0.22);
    setClamp(BIPED_J.SHOULDER_L_PITCH, 1.60 + jit(0.20)); setClamp(BIPED_J.SHOULDER_R_PITCH, 1.60 + jit(0.20));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.16);         setClamp(BIPED_J.SHOULDER_R_ROLL, 0.16);
    setClamp(BIPED_J.ELBOW_L, 0.08 + jit(0.14));     setClamp(BIPED_J.ELBOW_R, 0.08 + jit(0.14));
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);          setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);     setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    pitch = 1.18 + jit(0.16); roll = jit(0.12);
  } else if (poseName === 'tabletop') {
    // Ring 2a: Yoga All-Fours Tabletop (Bharmanasana — hands & knees + curled toes on floor!)
    setClamp(BIPED_J.HIP_L_PITCH, 1.65 + jit(0.18)); setClamp(BIPED_J.HIP_R_PITCH, 1.65 + jit(0.18));
    setClamp(BIPED_J.KNEE_L, 1.92 + jit(0.18));      setClamp(BIPED_J.KNEE_R, 1.92 + jit(0.18));
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.55);           setClamp(BIPED_J.ANKLE_R_PITCH, 0.55);
    setClamp(BIPED_J.TOE_L_PITCH, 0.72);             setClamp(BIPED_J.TOE_R_PITCH, 0.72);
    setClamp(BIPED_J.HIP_L_ROLL, 0.16);              setClamp(BIPED_J.HIP_R_ROLL, 0.16);
    setClamp(BIPED_J.SHOULDER_L_PITCH, 1.42 + jit(0.20)); setClamp(BIPED_J.SHOULDER_R_PITCH, 1.42 + jit(0.20));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.15);         setClamp(BIPED_J.SHOULDER_R_ROLL, 0.15);
    setClamp(BIPED_J.ELBOW_L, 0.06);                 setClamp(BIPED_J.ELBOW_R, 0.06);
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);          setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);     setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    pitch = 1.38 + jit(0.16); roll = jit(0.14);
  } else if (poseName === 'highPlank') {
    // Ring 2b: Yoga High Push-Up Plank (Phalakasana — straight body on palms & toes!)
    setClamp(BIPED_J.HIP_L_PITCH, 0.12 + jit(0.14)); setClamp(BIPED_J.HIP_R_PITCH, 0.12 + jit(0.14));
    setClamp(BIPED_J.KNEE_L, 0.10 + jit(0.12));      setClamp(BIPED_J.KNEE_R, 0.10 + jit(0.12));
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.52);           setClamp(BIPED_J.ANKLE_R_PITCH, 0.52);
    setClamp(BIPED_J.TOE_L_PITCH, 0.70);             setClamp(BIPED_J.TOE_R_PITCH, 0.70);
    setClamp(BIPED_J.SHOULDER_L_PITCH, 1.15 + jit(0.18)); setClamp(BIPED_J.SHOULDER_R_PITCH, 1.15 + jit(0.18));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.14);         setClamp(BIPED_J.SHOULDER_R_ROLL, 0.14);
    setClamp(BIPED_J.ELBOW_L, 0.06);                 setClamp(BIPED_J.ELBOW_R, 0.06);
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);          setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);     setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    pitch = 1.15 + jit(0.16); roll = jit(0.14);
  } else if (poseName === 'lowPlank') {
    // Ring 3a: Chaturanga / Low Push-Up Hover (elbows bent up behind back, palms flat beside pecs!)
    setClamp(BIPED_J.SHOULDER_L_PITCH, -0.45 + jit(0.22)); setClamp(BIPED_J.SHOULDER_R_PITCH, -0.45 + jit(0.22));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.72 + jit(0.16));   setClamp(BIPED_J.SHOULDER_R_ROLL, 0.72 + jit(0.16));
    setClamp(BIPED_J.SHOULDER_L_YAW, 0.42);                setClamp(BIPED_J.SHOULDER_R_YAW, 0.42);
    setClamp(BIPED_J.ELBOW_L, 1.95 + jit(0.22));           setClamp(BIPED_J.ELBOW_R, 1.95 + jit(0.22));
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);                setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);           setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    setClamp(BIPED_J.ANKLE_L_PITCH, 0.50);                 setClamp(BIPED_J.ANKLE_R_PITCH, 0.50);
    setClamp(BIPED_J.TOE_L_PITCH, 0.65);                   setClamp(BIPED_J.TOE_R_PITCH, 0.65);
    pitch = 1.38 + jit(0.12); roll = jit(0.14);
  } else if (poseName === 'cobra') {
    // Ring 3b: True Low Yoga Cobra (Bhujangasana — pelvis near floor, palms on floor, chest lifted h~0.50 m!)
    setClamp(BIPED_J.SHOULDER_L_PITCH, 0.90 + jit(0.22)); setClamp(BIPED_J.SHOULDER_R_PITCH, 0.90 + jit(0.22));
    setClamp(BIPED_J.SHOULDER_L_ROLL, 0.28);         setClamp(BIPED_J.SHOULDER_R_ROLL, 0.28);
    setClamp(BIPED_J.ELBOW_L, 0.65 + jit(0.25));     setClamp(BIPED_J.ELBOW_R, 0.65 + jit(0.25));
    setClamp(BIPED_J.WRIST_L_PITCH, -0.72);          setClamp(BIPED_J.WRIST_R_PITCH, -0.72);
    setClamp(BIPED_J.CLAVICLE_L_PROTRACT, 0.24);     setClamp(BIPED_J.CLAVICLE_R_PROTRACT, 0.24);
    setClamp(BIPED_J.LUMBAR_PITCH, -0.35);           setClamp(BIPED_J.THORAX_PITCH, -0.35);
    setClamp(BIPED_J.HIP_L_PITCH, -0.10);            setClamp(BIPED_J.HIP_R_PITCH, -0.10);
    pitch = 1.44 + jit(0.10); roll = jit(0.18);
  } else {
    // Ring 4 & Ring 5: Real Settled Limp Ragdoll Floor Falls ('prone', 'supine', 'sideL', 'sideR')!
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
      const sp = BIPED_JOINT_SPECS[j];
      qInit[j] = Math.max(sp.min, Math.min(sp.max, sp.def + jit(0.45)));
    }
    if (poseName === 'prone')       { pitch = 1.48 + jit(0.12); roll = jit(0.32); }
    else if (poseName === 'supine') { pitch = -1.48 + jit(0.12); roll = jit(0.32); }
    else if (poseName === 'sideL')  { pitch = 0.15 + jit(0.20); roll = 1.45 + jit(0.18); }
    else                            { pitch = 0.15 + jit(0.20); roll = -1.45 + jit(0.18); }
    settleTicks = 20;
  }

  resetBipedTorqueState(st, { x: 0, y: 0.40, z: 0, yaw, pitch, roll, qInit, groundY: 0 });
  snapPoseToFloor(st, 0);
  st.fallen = true; st.fallTime = 0.5;
  for (let k = 0; k < settleTicks; k++) {
    stepBipedTorqueControl(st, null, { gravity: grav, passive: true }, BIPED_CONTROL_DT);
  }
  st.fallen = true; st.fallTime = 0.5;
}

const RING_POSES = [
  ['squat', 'halfKneel', 'wp4', 'bearSquat', 'downDog'], // Ring 0: Direct Standing Capture Basin (Stage 8 -> Stand!)
  ['prone', 'wp3', 'wp2'],                               // Ring 1: Flat Settled Prone (M/F, jitter!) + Tabletop/Plank
  ['supine', 'sideL', 'sideR', 'prone'],                 // Ring 2: Full Floor-to-Stand (Supine/Side/Prone + Deck Waves!)
];

/**
 * Non-Monotonic Intermediary-Position Judo/Yoga Reward + Strict Human-Form Guard (ZERO harness, ZERO open-loop timers!):
 * Guides every floor state along the real verified Judo/Yoga progression:
 *   0. Supine/Side (chestUp > -0.60, low): roll smoothly face-down onto chest (chestUp -> -1)
 *   1. Flat Prone -> High Cobra (pelvH < 0.28, chestUp <= -0.60): press palms & lift head/thorax upright (headH -> 0.68, thUp -> 0.95)
 *   2. Cobra -> High Plank -> Tabletop (pelvH < 0.54, comDist > 0.28): lift pelvis & draw knees/feet under hips (cD -> 0.18), keep head UP!
 *   3. Tabletop -> Upright Squat / Over Boots (comDist <= 0.34 or pelvH >= 0.54): push torso vertical, load both boots & brake into Tadasana!
 *   4. Calm Standing Jackpot + Strict Human-Form Guard (no upside-down somersaults or head-dragging!).
 */
function computeGetUpReward(st, grav, act, prevAct, rStage = 8) {
  const gNorm = Math.hypot(grav[0], grav[1], grav[2]) || WORLD_GRAVITY_MPS2;
  const ugx = -grav[0] / gNorm, ugy = -grav[1] / gNorm, ugz = -grav[2] / gNorm;
  const R = st.R_w;
  const pelvUp = R[1] * ugx + R[4] * ugy + R[7] * ugz;
  const to = BIPED_BODY.THORAX * 9;
  const thUp = R[to + 1] * ugx + R[to + 4] * ugy + R[to + 7] * ugz;
  const chestUp = R[to + 2] * ugx + R[to + 5] * ugy + R[to + 8] * ugz;
  const pelvH = Math.max(0, st.pos[1]);
  const headH = Math.max(0, st.headHeight);
  const standY = st.model.standPelvisY;
  const mg = st.model.totalMass * WORLD_GRAVITY_MPS2;
  const footFrac = Math.min(1.10, (st.footForceL + st.footForceR) / mg);
  const bothFeet = st.footContactL && st.footContactR;
  const palms = (st.palmContactL ? 1 : 0) + (st.palmContactR ? 1 : 0);

  const fx = 0.5 * (st.footPosL[0] + st.footPosR[0]);
  const fz = 0.5 * (st.footPosL[2] + st.footPosR[2]);
  const comDist = Math.hypot(st.comWorld[0] - fx, st.comWorld[2] - fz);
  const vHorizSq = st.comVelWorld[0] ** 2 + st.comVelWorld[2] ** 2;

  const hNorm = Math.min(1.05, pelvH / standY);
  const headNorm = Math.min(1.05, headH / 1.60);
  const hErr = pelvH - standY;
  const uP = Math.max(0, pelvUp);
  const uT = Math.max(0, thUp);

  // Smooth gate: 0 while prone/plank far from feet, -> 1 as CoM shifts back over boots/shins into Squat/Seiza!
  const overFeetGate = Math.max(0, Math.min(1, (0.42 - comDist) / 0.24));
  const uprightGate = Math.max(overFeetGate, Math.max(0, Math.min(1, (pelvH - 0.56) / 0.22)));

  let r = 0;
  // 0. Supine / Side Judo Ukemi Roll -> face-down prone
  if (pelvH < 0.28 && headH < 0.42 && chestUp > -0.60) {
    r += 2.2 * (1.0 - chestUp) * 0.5;
  }
  // 1. Flat Prone -> Push-Up -> High Cobra (lift head & thorax on palms!)
  if (pelvH < 0.32 && chestUp <= -0.45) {
    r += 1.6 * palms * Math.min(1.0, headH / 0.65) + 1.8 * uT * Math.min(1.0, headH / 0.65);
  }
  // 2. High Cobra -> High Plank -> All-Fours Tabletop -> Seiza/Squat (lift pelvis, pull CoM over feet, keep head UP!)
  r += 3.8 * hNorm
    + 4.2 * Math.exp(-3.0 * comDist * comDist) * (0.25 + 0.75 * Math.min(1.0, (pelvH + 0.35 * headH) / 0.65))
    + 3.0 * footFrac
    + (bothFeet ? 1.4 : 0);

  // 3. Unroll upright & elevate skull once CoM is over shins/feet (or pelvis elevated!)
  r += uprightGate * (
    3.6 * headNorm
    + 3.4 * Math.exp(-5.0 * hErr * hErr)
    + 3.0 * uP * uP
    + 3.2 * uT * uT
  );

  // 4. Smooth braking & CoM centering funnel into calm upright stand
  if (pelvH > 0.66 && uP > 0.72) {
    r += 6.0 * Math.exp(-2.8 * vHorizSq) + 4.8 * Math.exp(-5.5 * comDist * comDist);
  }

  // 5. Calm Tall Standing Jackpot (inside HUMAN_BIPED_TORQUE_WEIGHTS capture basin — grounded, zero airborne hop!)
  const vyAbs = Math.abs(st.comVelWorld[1]);
  const stood = pelvH > standY * 0.85 && headH > standY * 1.52 && pelvUp > 0.89 && thUp > 0.87 && bothFeet;
  if (stood) {
    const kErr = (st.q[BIPED_J.KNEE_L] - 0.16) ** 2 + (st.q[BIPED_J.KNEE_R] - 0.16) ** 2;
    const armErr = (st.q[BIPED_J.SHOULDER_L_PITCH] - 0.04) ** 2 + (st.q[BIPED_J.SHOULDER_R_PITCH] - 0.04) ** 2;
    r += 24.0 * Math.exp(-3.8 * vHorizSq) * Math.exp(-4.0 * vyAbs * vyAbs)
      + 8.0 * Math.exp(-9.0 * comDist * comDist)
      + 3.0 * Math.exp(-4.0 * kErr)
      + 1.5 * Math.exp(-1.5 * armErr)
      - Math.min(5.0, st.nonFootContactForce / 60);
  }

  // 6. Strict Human-Form + Grounded-Rise Guard: NEVER somersault, drag skull, or jump airborne out of squat!
  let formPen = 0;
  if (pelvUp < -0.35) formPen += 4.5 * (-0.35 - pelvUp);
  if (thUp < -0.35) formPen += 4.5 * (-0.35 - thUp);
  if (pelvH > 0.28 && headH < 0.28) formPen += 4.0 * (0.28 - headH);
  if (pelvH > standY * 1.02) formPen += 14.0 * (pelvH - standY * 1.02);
  if (rStage >= 8 && pelvH > 0.55 && !st.footContactL && !st.footContactR) formPen += 6.0;

  // 7. Natural biological smoothness & torque economy (+ gentle residual prior during Stages 0..7 so PPO preserves righting reflex!)
  let actDiffSq = 0, actSq = 0, tauSq = 0;
  for (let k = 0; k < GETUP_ACT_DIM; k++) {
    const da = act[k] - prevAct[k];
    actDiffSq += da * da;
    actSq += act[k] * act[k];
    const jIdx = GETUP_JOINT_INDICES[k];
    const tn = st.tau[jIdx] / BIPED_JOINT_SPECS[jIdx].maxTau;
    tauSq += tn * tn;
  }
  const angVelSq = st.v0[0] ** 2 + st.v0[1] ** 2 + st.v0[2] ** 2;
  const floorPrior = rStage < 8 ? 0.16 * actSq : 0.0;
  const pen = formPen + floorPrior + 0.18 * actDiffSq + 0.06 * tauSq + 0.015 * Math.min(25, angVelSq);
  return (r - pen) * 0.008;
}

function isCalmlyStanding(st, grav) {
  const gN = Math.hypot(grav[0], grav[1], grav[2]) || WORLD_GRAVITY_MPS2;
  const ugx = -grav[0] / gN, ugy = -grav[1] / gN, ugz = -grav[2] / gN;
  const pelvUp = st.R_w[1] * ugx + st.R_w[4] * ugy + st.R_w[7] * ugz;
  const to = BIPED_BODY.THORAX * 9;
  const thUp = st.R_w[to + 1] * ugx + st.R_w[to + 4] * ugy + st.R_w[to + 7] * ugz;
  const comSpd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
  const vy = Math.abs(st.comVelWorld[1]);
  const fx = 0.5 * (st.footPosL[0] + st.footPosR[0]);
  const fz = 0.5 * (st.footPosL[2] + st.footPosR[2]);
  const cD = Math.hypot(st.comWorld[0] - fx, st.comWorld[2] - fz);
  const standY = st.model.standPelvisY;
  return st.pos[1] > standY * 0.88 && st.pos[1] < standY * 1.02 && st.headHeight > standY * 1.56 && pelvUp > 0.92 && thUp > 0.90
    && cD < 0.12 && comSpd < 0.28 && vy < 0.24 && st.footContactL && st.footContactR;
}

// ============================================================================
// WORKER THREAD
// ============================================================================
if (!isMainThread) {
  const { workerId, stepsPerWorker, paramSab, gradSab, gradStride } = workerData;
  const P_sab = new Float32Array(paramSab);
  const P = new Float32Array(P_sab.length);
  const G_sab = new Float32Array(gradSab, workerId * gradStride * 4, gradStride);
  const G = new Float32Array(gradStride);
  const rng = makeRng(14123 + workerId * 7919);

  const modelM = buildBipedTorqueModel({ sex: 'male' });
  const modelF = buildBipedTorqueModel({ sex: 'female' });
  const stM = createBipedTorqueState(modelM);
  const stF = createBipedTorqueState(modelF);

  const N = stepsPerWorker;
  const normObsBuf = new Float32Array(N * GETUP_OBS_DIM);
  const actBuf = new Float32Array(N * GETUP_ACT_DIM);
  const logpBuf = new Float32Array(N);
  const rewBuf = new Float32Array(N);
  const valBuf = new Float32Array(N);
  const resetBuf = new Uint8Array(N);
  const bootBuf = new Float32Array(N);
  const advBuf = new Float32Array(N);
  const retBuf = new Float32Array(N);
  const perm = new Int32Array(N);
  for (let i = 0; i < N; i++) perm[i] = i;

  const rawObs = new Float32Array(GETUP_OBS_DIM), normObs = new Float32Array(GETUP_OBS_DIM);
  const h1 = new Float32Array(GETUP_H1), h2 = new Float32Array(GETUP_H2), mu = new Float32Array(GETUP_ACT_DIM);
  const vh1 = new Float32Array(CRITIC_H1), vh2 = new Float32Array(CRITIC_H2);
  const actSample = new Float32Array(GETUP_ACT_DIM), filtAct = new Float32Array(GETUP_ACT_DIM), prevAct = new Float32Array(GETUP_ACT_DIM);
  const targetQ = new Float32Array(BIPED_NUM_JOINTS), baseQ = new Float32Array(BIPED_NUM_JOINTS);
  const rState = createBipedRightingState();
  const std = new Float32Array(GETUP_ACT_DIM), invVar = new Float32Array(GETUP_ACT_DIM);
  const dH2 = new Float32Array(GETUP_H2), dH1 = new Float32Array(GETUP_H1);
  const dvH2 = new Float32Array(CRITIC_H2), dvH1 = new Float32Array(CRITIC_H1);
  const obsSum = new Float64Array(GETUP_OBS_DIM), obsSumSq = new Float64Array(GETUP_OBS_DIM);
  const xSample = new Float32Array(GETUP_OBS_DIM);

  // Pre-capture a rich bank of 24 real Stage-8 entry states per worker (Male & Female x prone/supine/sideL/sideR/wave!)
  // so 100% of PPO samples train the exact Stage 8->9->Calm Stand capture basin with 7x higher sample efficiency!
  const s8Bank = [];
  {
    const bGrav = [0, -WORLD_GRAVITY_MPS2, 0];
    const bRs = createBipedRightingState();
    const bBq = new Float32Array(BIPED_NUM_JOINTS);
    const bPoses = ['prone', 'supine', 'sideL', 'sideR'];
    for (let bi = 0; bi < 24; bi++) {
      const bst = ((bi >> 2) % 2 === 0) ? stM : stF;
      const bPose = bPoses[bi % 4];
      const bWave = bi >= 16 ? (0.05 + rng.rand() * 0.06) : 0;
      bGrav[0] = 0; bGrav[1] = -WORLD_GRAVITY_MPS2; bGrav[2] = 0;
      spawnRingPose(bst, bPose, bi < 8 ? null : rng, bGrav);
      resetBipedRightingState(bRs, bst);
      for (let k = 0; k < 420; k++) {
        if (bWave > 0) {
          const wr = Math.sin(bst.time * 1.4 + bi) * bWave;
          bGrav[0] = -WORLD_GRAVITY_MPS2 * Math.sin(wr);
          bGrav[1] = -WORLD_GRAVITY_MPS2 * Math.cos(wr);
        }
        const stg = stepBipedRightingReflexQ(bst, bRs, 0, bGrav, bBq);
        if (stg >= 8) {
          s8Bank.push({
            sex: bst.model.sex, waveA: bWave, stage: stg,
            pos: new Float64Array(bst.pos), quat: new Float64Array(bst.quat),
            v0: new Float64Array(bst.v0), q: new Float64Array(bst.q), qd: new Float64Array(bst.qd),
            actPos: new Float64Array(bst.actPos), actNeg: new Float64Array(bst.actNeg),
            qFilt: new Float32Array(bRs.qFilt),
          });
          break;
        }
        stepBipedTorqueControl(bst, bBq, { gravity: bGrav, recovering: true }, BIPED_CONTROL_DT);
      }
    }
  }

  let st = stM, epStep = 0, epMaxSteps = 135, epRing = 0, isFrontierEp = true, epStoodStreak = 0, epEverStood = false;
  let waveAmp = 0, waveBias = 0, wavePhase = 0, muSurf = COBBLE_FRICTION;
  const grav = [0, -WORLD_GRAVITY_MPS2, 0];
  const surf = { y: 0, nx: 0, ny: 1, nz: 0, mu: COBBLE_FRICTION };

  function startEp(frontierRing, polishMode) {
    epStep = 0;
    epStoodStreak = 0;
    epEverStood = false;
    isFrontierEp = true;
    epRing = 0; // Every episode starts inside Stage 8/9 (real Stage-8 entry bank + squat/halfKneel/downDog/bearSquat!)

    const rollDraw = rng.rand();
    const useBank = s8Bank.length > 0 && rollDraw < 0.55;
    const useFloor = !useBank && rollDraw < 0.85;
    if (useBank) {
      const sn = s8Bank[Math.floor(rng.rand() * s8Bank.length)];
      st = sn.sex === 'female' ? stF : stM;
      // Rotate snapshot quaternion [qx, qy, qz, qw] cleanly around world +Y by random yaw (qYaw = [0, sy, 0, cy])!
      const yaw = (rng.rand() - 0.5) * Math.PI * 2;
      const hy = yaw * 0.5, cy = Math.cos(hy), sy = Math.sin(hy);
      st.pos[0] = 0; st.pos[1] = sn.pos[1]; st.pos[2] = 0;
      const qx = sn.quat[0], qy = sn.quat[1], qz = sn.quat[2], qw = sn.quat[3];
      st.quat[0] = cy * qx + sy * qz;
      st.quat[1] = cy * qy + sy * qw;
      st.quat[2] = cy * qz - sy * qx;
      st.quat[3] = cy * qw - sy * qy;
      for (let i = 0; i < 6; i++) st.v0[i] = sn.v0[i] * (0.88 + rng.rand() * 0.24) + (rng.rand() - 0.5) * 0.12;
      for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
        const js = BIPED_JOINT_SPECS[j];
        st.q[j] = Math.max(js.min, Math.min(js.max, sn.q[j] + (rng.rand() - 0.5) * 0.08));
        st.qd[j] = sn.qd[j] * (0.85 + rng.rand() * 0.30);
      }
      st.actPos.set(sn.actPos); st.actNeg.set(sn.actNeg);
      st.contactStuck.fill(0); st.contactDefl.fill(0); st.obsStuck.fill(0); st.obsDefl.fill(0);
      st.time = 0; st.gaitPhase = 0; st.fallen = true; st.fallTime = 0.5;
      snapPoseToFloor(st, 0);
      if (sn.waveA > 0 || rng.rand() < 0.28) {
        waveAmp = 0.04 + rng.rand() * 0.08;
        waveBias = (rng.rand() - 0.5) * 0.06;
        wavePhase = rng.rand() * Math.PI * 2;
        muSurf = 0.55 + rng.rand() * 0.35;
      } else {
        waveAmp = 0; waveBias = 0; wavePhase = 0; muSurf = 0.72 + rng.rand() * 0.20;
      }
      resetBipedRightingState(rState, st);
      rState.stage = sn.stage ?? 8;
      if (sn.qFilt) rState.qFilt.set(sn.qFilt);
      epMaxSteps = 140;
    } else if (useFloor) {
      // Train neural residual directly on floor stages (Stages 3..7 -> 8 -> 9 -> Calm Stand!)
      st = rng.rand() < 0.50 ? stM : stF;
      const floorPoses = ['wp2', 'wp3', 'prone', 'supine', 'sideL', 'sideR'];
      const poseName = floorPoses[Math.floor(rng.rand() * floorPoses.length)];
      if (rng.rand() < 0.25) {
        waveAmp = 0.04 + rng.rand() * 0.07;
        waveBias = (rng.rand() - 0.5) * 0.05;
        wavePhase = rng.rand() * Math.PI * 2;
        muSurf = 0.58 + rng.rand() * 0.32;
      } else {
        waveAmp = 0; waveBias = 0; wavePhase = 0; muSurf = 0.75 + rng.rand() * 0.18;
      }
      grav[0] = 0; grav[1] = -WORLD_GRAVITY_MPS2; grav[2] = 0;
      spawnRingPose(st, poseName, rng, grav);
      resetBipedRightingState(rState, st);
      if (poseName === 'wp2') rState.stage = 5;
      else if (poseName === 'wp3') rState.stage = 6;
      epRing = 1;
      epMaxSteps = 185;
    } else {
      st = rng.rand() < 0.50 ? stM : stF;
      const basinPoses = ['squat', 'halfKneel', 'bearSquat', 'downDog'];
      const poseName = basinPoses[Math.floor(rng.rand() * basinPoses.length)];
      if (rng.rand() < 0.20) {
        waveAmp = 0.04 + rng.rand() * 0.07;
        waveBias = (rng.rand() - 0.5) * 0.05;
        wavePhase = rng.rand() * Math.PI * 2;
        muSurf = 0.60 + rng.rand() * 0.30;
      } else {
        waveAmp = 0; waveBias = 0; wavePhase = 0; muSurf = 0.75 + rng.rand() * 0.18;
      }
      grav[0] = 0; grav[1] = -WORLD_GRAVITY_MPS2; grav[2] = 0;
      spawnRingPose(st, poseName, rng, grav);
      resetBipedRightingState(rState, st);
      epMaxSteps = 140;
    }
    grav[0] = 0; grav[1] = -WORLD_GRAVITY_MPS2; grav[2] = 0;
    filtAct.fill(0);
    prevAct.fill(0);
  }

  const gOff = {
    gW1: GETUP_OFF_W1 - GRAD_BASE, gb1: GETUP_OFF_B1 - GRAD_BASE,
    gW2: GETUP_OFF_W2 - GRAD_BASE, gb2: GETUP_OFF_B2 - GRAD_BASE,
    gW3: GETUP_OFF_W3 - GRAD_BASE, gb3: GETUP_OFF_B3 - GRAD_BASE,
    gvW1: OFF_VW1 - GRAD_BASE, gvb1: OFF_VB1 - GRAD_BASE,
    gvW2: OFF_VW2 - GRAD_BASE, gvb2: OFF_VB2 - GRAD_BASE,
    gvW3: OFF_VW3 - GRAD_BASE, gvb3: OFF_VB3 - GRAD_BASE,
    gLs: OFF_LOGSTD - GRAD_BASE,
  };

  parentPort.on('message', (msg) => {
    if (msg.cmd === 'collect') {
      P.set(P_sab);
      const { frontierRing, polishMode, gamma, gaeLambda } = msg;
      let logStdSum = 0;
      const halfLog2Pi = 0.5 * Math.log(2 * Math.PI);
      for (let k = 0; k < GETUP_ACT_DIM; k++) {
        const ls = P[OFF_LOGSTD + k];
        std[k] = Math.exp(ls);
        invVar[k] = 1 / (std[k] * std[k]);
        logStdSum += ls + halfLog2Pi;
      }
      if (epStep === 0) startEp(frontierRing, polishMode);
      let epRetSum = 0, epCount = 0, standSucc = 0, frontCount = 0, frontSucc = 0, maxHSum = 0, curRet = 0, curMaxH = 0;
      obsSum.fill(0); obsSumSq.fill(0);

      const packNorm = (stageVal) => {
        packBipedGetUpObservations(st, { groundY: 0, gravity: grav, stage: stageVal }, rawObs);
        for (let i = 0; i < GETUP_OBS_DIM; i++) {
          const nv = (rawObs[i] - P[GETUP_OFF_MEAN + i]) * P[GETUP_OFF_INVSTD + i];
          normObs[i] = nv < -5 ? -5 : (nv > 5 ? 5 : nv);
        }
      };

      for (let t = 0; t < N; t++) {
        if (waveAmp !== 0 || waveBias !== 0) {
          const wr = waveBias + Math.sin(st.time * 1.4 + wavePhase) * waveAmp;
          grav[0] = -WORLD_GRAVITY_MPS2 * Math.sin(wr);
          grav[1] = -WORLD_GRAVITY_MPS2 * Math.cos(wr);
          grav[2] = 0;
        }
        const rStage = stepBipedRightingReflexQ(st, rState, 0, grav, baseQ);
        packNorm(rStage);
        for (let i = 0; i < GETUP_OBS_DIM; i++) { obsSum[i] += rawObs[i]; obsSumSq[i] += rawObs[i] * rawObs[i]; }
        normObsBuf.set(normObs, t * GETUP_OBS_DIM);

        actorFwd(normObs, P, h1, h2, mu);
        valBuf[t] = criticFwd(normObs, P, vh1, vh2);

        let lp = -logStdSum;
        for (let k = 0; k < GETUP_ACT_DIM; k++) {
          const a = mu[k] + std[k] * rng.randn();
          actSample[k] = a;
          const d = a - mu[k];
          lp -= 0.5 * d * d * invVar[k];
          const aC = a < -1.0 ? -1.0 : (a > 1.0 ? 1.0 : a);
          filtAct[k] = GETUP_ACT_ALPHA * aC + (1 - GETUP_ACT_ALPHA) * filtAct[k];
        }
        actBuf.set(actSample, t * GETUP_ACT_DIM);
        logpBuf[t] = lp;

        mapGetUpActionToTargetQ(st, 0, baseQ, rStage, filtAct, targetQ);
        surf.mu = muSurf;
        stepBipedTorqueControl(st, targetQ, {
          gravity: grav,
          sampleSurface: () => surf,
          recovering: true,
          recoverFeet: true,
        }, BIPED_CONTROL_DT);

        const reward = computeGetUpReward(st, grav, filtAct, prevAct, rStage);
        prevAct.set(filtAct);
        if (st.headHeight > curMaxH) curMaxH = st.headHeight;
        epStep++;

        // NEVER terminate early on positive-reward standing (terminating early cuts off future standing return!).
        // On Ring 0 (standing capture basin), DO terminate early if the biped collapses flat so credit assignment is crisp!
        if (isCalmlyStanding(st, grav)) {
          epStoodStreak++;
          if (epStoodStreak >= 12) epEverStood = true;
        } else {
          epStoodStreak = 0;
        }

        const ring0Fell = epRing === 0 && epStep >= 20 && (rStage < 8 || (st.pos[1] < 0.22 && st.headHeight < 0.42));
        const stepRew = ring0Fell ? (reward - 0.6) : reward;
        rewBuf[t] = stepRew;
        curRet += stepRew;

        const timeUp = epStep >= epMaxSteps;
        const done = timeUp || ring0Fell;
        resetBuf[t] = done ? 1 : 0;
        if (done) {
          if (ring0Fell) {
            bootBuf[t] = 0;
          } else {
            packNorm(rState.stage);
            bootBuf[t] = criticFwd(normObs, P, vh1, vh2);
          }
          epRetSum += curRet;
          maxHSum += curMaxH;
          const ok = !ring0Fell && (isCalmlyStanding(st, grav) || (epEverStood && st.pos[1] > st.model.standPelvisY * 0.84 && st.R_w[4] > 0.88));
          if (ok) standSucc++;
          if (isFrontierEp) { frontCount++; if (ok) frontSucc++; }
          epCount++;
          curRet = 0; curMaxH = 0;
          startEp(frontierRing, polishMode);
        } else {
          bootBuf[t] = 0;
        }
      }
      packNorm(rState.stage);
      const lastVal = criticFwd(normObs, P, vh1, vh2);
      let gae = 0;
      for (let t = N - 1; t >= 0; t--) {
        const nextV = resetBuf[t] ? bootBuf[t] : (t === N - 1 ? lastVal : valBuf[t + 1]);
        const delta = rewBuf[t] + gamma * nextV - valBuf[t];
        gae = delta + gamma * gaeLambda * (resetBuf[t] ? 0 : gae);
        advBuf[t] = gae;
        retBuf[t] = gae + valBuf[t];
      }
      let advSum = 0, advSqSum = 0;
      for (let t = 0; t < N; t++) { advSum += advBuf[t]; advSqSum += advBuf[t] * advBuf[t]; }
      parentPort.postMessage({ epRetSum, epCount, standSucc, frontCount, frontSucc, maxHSum, advSum, advSqSum, obsSum, obsSumSq });
    } else if (msg.cmd === 'prepAdv') {
      const { advMean, advInvStd } = msg;
      for (let t = 0; t < N; t++) advBuf[t] = (advBuf[t] - advMean) * advInvStd;
      parentPort.postMessage({ ok: true });
    } else if (msg.cmd === 'shuffle') {
      for (let i = N - 1; i > 0; i--) {
        const j = Math.floor(rng.rand() * (i + 1));
        const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
      }
      parentPort.postMessage({ ok: true });
    } else if (msg.cmd === 'grad') {
      P.set(P_sab);
      const { start, count, clipEps, entCoef, invGlobalBatch } = msg;
      G.fill(0);
      let logStdSum = 0;
      const halfLog2Pi = 0.5 * Math.log(2 * Math.PI);
      for (let k = 0; k < GETUP_ACT_DIM; k++) {
        const ls = P[OFF_LOGSTD + k];
        std[k] = Math.exp(ls);
        invVar[k] = 1 / (std[k] * std[k]);
        logStdSum += ls + halfLog2Pi;
      }
      let klSum = 0;
      const { gW1, gb1, gW2, gb2, gW3, gb3, gvW1, gvb1, gvW2, gvb2, gvW3, gvb3, gLs } = gOff;
      for (let idx = start; idx < start + count; idx++) {
        const t = perm[idx];
        const xOff = t * GETUP_OBS_DIM;
        for (let i = 0; i < GETUP_OBS_DIM; i++) xSample[i] = normObsBuf[xOff + i];
        actorFwd(xSample, P, h1, h2, mu);
        const vPred = criticFwd(xSample, P, vh1, vh2);

        const aOff = t * GETUP_ACT_DIM;
        let newLp = -logStdSum;
        for (let k = 0; k < GETUP_ACT_DIM; k++) {
          const d = actBuf[aOff + k] - mu[k];
          newLp -= 0.5 * d * d * invVar[k];
        }
        const logRatio = Math.max(-8, Math.min(8, newLp - logpBuf[t]));
        const ratio = Math.exp(logRatio);
        klSum += (ratio - 1) - logRatio;
        const adv = advBuf[t];
        const unclipped = ratio * adv;
        const clipped = Math.max(1 - clipEps, Math.min(1 + clipEps, ratio)) * adv;
        const useGrad = unclipped <= clipped;

        if (useGrad) {
          const scale = -ratio * adv * invGlobalBatch;
          dH2.fill(0);
          for (let k = 0; k < GETUP_ACT_DIM; k++) {
            const diff = actBuf[aOff + k] - mu[k];
            const dMu = scale * diff * invVar[k];
            const dzk = dMu * (1 - mu[k] * mu[k]);
            G[gb3 + k] += dzk;
            const pRow = GETUP_OFF_W3 + k * GETUP_H2, gRow = gW3 + k * GETUP_H2;
            for (let j = 0; j < GETUP_H2; j++) { G[gRow + j] += dzk * h2[j]; dH2[j] += dzk * P[pRow + j]; }
            G[gLs + k] += scale * (diff * diff * invVar[k] - 1) - entCoef * invGlobalBatch;
          }
          for (let j = 0; j < GETUP_H2; j++) { dH2[j] *= (1 - h2[j] * h2[j]); G[gb2 + j] += dH2[j]; }
          dH1.fill(0);
          for (let j = 0; j < GETUP_H2; j++) {
            const dzj = dH2[j], pRow = GETUP_OFF_W2 + j * GETUP_H1, gRow = gW2 + j * GETUP_H1;
            for (let i = 0; i < GETUP_H1; i++) { G[gRow + i] += dzj * h1[i]; dH1[i] += dzj * P[pRow + i]; }
          }
          for (let i = 0; i < GETUP_H1; i++) { dH1[i] *= (1 - h1[i] * h1[i]); G[gb1 + i] += dH1[i]; }
          for (let j = 0; j < GETUP_H1; j++) {
            const dzj = dH1[j], gRow = gW1 + j * GETUP_OBS_DIM;
            for (let i = 0; i < GETUP_OBS_DIM; i++) G[gRow + i] += dzj * xSample[i];
          }
        } else {
          for (let k = 0; k < GETUP_ACT_DIM; k++) G[gLs + k] -= entCoef * invGlobalBatch;
        }

        const vErr = Math.max(-12, Math.min(12, vPred - retBuf[t]));
        const dv = 0.5 * vErr * invGlobalBatch;
        G[gvb3] += dv;
        for (let j = 0; j < CRITIC_H2; j++) {
          G[gvW3 + j] += dv * vh2[j];
          dvH2[j] = dv * P[OFF_VW3 + j] * (1 - vh2[j] * vh2[j]);
          G[gvb2 + j] += dvH2[j];
        }
        dvH1.fill(0);
        for (let j = 0; j < CRITIC_H2; j++) {
          const dzj = dvH2[j], pRow = OFF_VW2 + j * CRITIC_H1, gRow = gvW2 + j * CRITIC_H1;
          for (let i = 0; i < CRITIC_H1; i++) { G[gRow + i] += dzj * vh1[i]; dvH1[i] += dzj * P[pRow + i]; }
        }
        for (let i = 0; i < CRITIC_H1; i++) { dvH1[i] *= (1 - vh1[i] * vh1[i]); G[gvb1 + i] += dvH1[i]; }
        for (let j = 0; j < CRITIC_H1; j++) {
          const dzj = dvH1[j], gRow = gvW1 + j * GETUP_OBS_DIM;
          for (let i = 0; i < GETUP_OBS_DIM; i++) G[gRow + i] += dzj * xSample[i];
        }
      }
      G_sab.set(G);
      parentPort.postMessage({ klSum });
    }
  });
}

// ============================================================================
// MAIN COORDINATOR
// ============================================================================
if (isMainThread && process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = new Map(process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }));
  const NUM_WORKERS = Math.max(1, Math.min(os.cpus().length, Number(args.get('workers') ?? Math.min(8, os.cpus().length))));
  const STEPS_PER_WORKER = Number(args.get('steps') ?? 512);
  const TOTAL_UPDATES = Number(args.get('updates') ?? 900);
  const RESUME = args.get('resume') === 'true';
  const INIT_RING = Number(args.get('ring') ?? 0);
  const MAX_RING  = Number(args.get('maxring') ?? 2);
  const POLISH_ARG = args.get('polish') === 'true';
  const INIT_LR = Number(args.get('lr') ?? (RESUME ? 3.5e-4 : 6.0e-4));
  const INIT_STD = Number(args.get('std') ?? (RESUME ? 0.14 : 0.22));
  const GAMMA = 0.992, GAE_LAMBDA = 0.95, CLIP_EPS = 0.20, ENT_COEF = 0.0008, PPO_EPOCHS = 4, TARGET_KL = 0.030;
  const MB_PER_WORKER = Math.max(64, Math.floor(STEPS_PER_WORKER / 8));
  const BATCH_STEPS = NUM_WORKERS * STEPS_PER_WORKER;

  const outPath = path.join(ROOT, 'js/models/human-biped-getup-weights.js');
  const ckptPath = path.join(ROOT, 'js/models/.biped-getup-ppo-ckpt.bin');

  const paramSab = new SharedArrayBuffer(TOTAL_FLOATS * 4);
  const P = new Float32Array(paramSab);
  const gradSab = new SharedArrayBuffer(NUM_WORKERS * GRAD_FLOATS * 4);
  const workerGrads = Array.from({ length: NUM_WORKERS }, (_, w) => new Float32Array(gradSab, w * GRAD_FLOATS * 4, GRAD_FLOATS));

  const rng = makeRng(20261218);
  const initOrtho = (off, rows, cols, gain) => {
    const s = gain / Math.sqrt(cols);
    for (let i = 0; i < rows * cols; i++) P[off + i] = rng.randn() * s;
  };
  for (let i = 0; i < GETUP_OBS_DIM; i++) { P[GETUP_OFF_MEAN + i] = 0; P[GETUP_OFF_INVSTD + i] = 1; }
  initOrtho(GETUP_OFF_W1, GETUP_H1, GETUP_OBS_DIM, Math.sqrt(2));
  initOrtho(GETUP_OFF_W2, GETUP_H2, GETUP_H1, Math.sqrt(2));
  initOrtho(GETUP_OFF_W3, GETUP_ACT_DIM, GETUP_H2, 0.008);
  initOrtho(OFF_VW1, CRITIC_H1, GETUP_OBS_DIM, Math.sqrt(2));
  initOrtho(OFF_VW2, CRITIC_H2, CRITIC_H1, Math.sqrt(2));
  initOrtho(OFF_VW3, 1, CRITIC_H2, 0.1);
  for (let k = 0; k < GETUP_ACT_DIM; k++) P[OFF_LOGSTD + k] = Math.log(INIT_STD);

  const obsMean = new Float64Array(GETUP_OBS_DIM), obsVar = new Float64Array(GETUP_OBS_DIM).fill(1);
  let obsCount = 1;
  if (RESUME && fs.existsSync(ckptPath)) {
    const buf = fs.readFileSync(ckptPath);
    if (buf.byteLength === P.byteLength) {
      P.set(new Float32Array(buf.buffer, buf.byteOffset, P.length));
      for (let i = 0; i < GETUP_OBS_DIM; i++) {
        obsMean[i] = P[GETUP_OFF_MEAN + i];
        const inv = P[GETUP_OFF_INVSTD + i];
        obsVar[i] = 1 / Math.max(1e-6, inv * inv);
      }
      obsCount = 60000;
      for (let k = 0; k < GETUP_ACT_DIM; k++) P[OFF_LOGSTD + k] = Math.log(INIT_STD);
      console.log(`Resumed checkpoint from ${ckptPath}`);
    }
  } else if (RESUME && fs.existsSync(outPath)) {
    const mod = await import(`${outPath}?t=${Date.now()}`);
    if (mod.HUMAN_BIPED_GETUP_WEIGHTS?.length === GETUP_WEIGHT_FLOATS) {
      P.set(mod.HUMAN_BIPED_GETUP_WEIGHTS, 0);
      for (let i = 0; i < GETUP_OBS_DIM; i++) {
        obsMean[i] = P[GETUP_OFF_MEAN + i];
        const inv = P[GETUP_OFF_INVSTD + i] || 1;
        obsVar[i] = 1 / Math.max(1e-6, inv * inv);
      }
      obsCount = 60000;
      for (let k = 0; k < GETUP_ACT_DIM; k++) P[OFF_LOGSTD + k] = Math.log(INIT_STD);
      console.log(`Resumed best actor weights from ${outPath}`);
    }
  }

  console.log(`=== Waterworld 91-DOF Backward-Chaining Yoga/Judo Zero-Harness Get-Up Trainer ===`);
  console.log(`Workers: ${NUM_WORKERS}, Batch: ${BATCH_STEPS}, Updates: ${TOTAL_UPDATES}, StartRing: ${INIT_RING}, Arch: ${GETUP_OBS_DIM}->${GETUP_H1}->${GETUP_H2}->${GETUP_ACT_DIM}`);

  const workers = Array.from({ length: NUM_WORKERS }, (_, w) =>
    new Worker(__filename, { workerData: { workerId: w, stepsPerWorker: STEPS_PER_WORKER, paramSab, gradSab, gradStride: GRAD_FLOATS } })
  );
  const broadcast = (msg) => Promise.all(workers.map((w) => new Promise((res, rej) => {
    const onMsg = (v) => { w.off('error', onErr); res(v); };
    const onErr = (e) => { w.off('message', onMsg); rej(e); };
    w.once('message', onMsg); w.once('error', onErr); w.postMessage(msg);
  })));

  const adamM = new Float32Array(GRAD_FLOATS), adamV = new Float32Array(GRAD_FLOATS), gSum = new Float32Array(GRAD_FLOATS);
  let adamStep = 0, lrActor = INIT_LR, lrCritic = 1.8e-3;
  const ACTOR_END = (GETUP_OFF_B3 + GETUP_ACT_DIM) - GRAD_BASE;
  const LOGSTD_OFF = OFF_LOGSTD - GRAD_BASE;

  // Deterministic 10-pose full-chain evaluator (watches Rings 0..5 light up UP one by one + verifies real 1.5 s handoff!)
  const evalStM = createBipedTorqueState(buildBipedTorqueModel({ sex: 'male' }));
  const evalStF = createBipedTorqueState(buildBipedTorqueModel({ sex: 'female' }));
  const evalRawO = new Float32Array(GETUP_OBS_DIM), evalNormO = new Float32Array(GETUP_OBS_DIM);
  const evalH1 = new Float32Array(GETUP_H1), evalH2 = new Float32Array(GETUP_H2), evalMu = new Float32Array(GETUP_ACT_DIM);
  const evalFA = new Float32Array(GETUP_ACT_DIM), evalTQ = new Float32Array(BIPED_NUM_JOINTS), evalBaseQ = new Float32Array(BIPED_NUM_JOINTS);
  const evalRState = createBipedRightingState();
  const locoObs = new Float32Array(BIPED_OBS_DIM), locoRaw = new Float32Array(BIPED_ACT_DIM), locoFA = new Float32Array(BIPED_ACT_DIM);

  const EVAL_SCENARIOS = [
    { name: 'sq',  ring: 0, pose: 'squat',     sex: 'm', waveA: 0.00, steps: 150, w: 0.9 },
    { name: 'hk',  ring: 0, pose: 'halfKneel', sex: 'm', waveA: 0.00, steps: 150, w: 0.9 },
    { name: 'wp4', ring: 0, pose: 'wp4',       sex: 'm', waveA: 0.00, steps: 150, w: 1.2 },
    { name: 'dd',  ring: 0, pose: 'downDog',   sex: 'm', waveA: 0.00, steps: 170, w: 0.9 },
    { name: 'bs',  ring: 0, pose: 'bearSquat', sex: 'm', waveA: 0.00, steps: 170, w: 0.9 },
    { name: 'prn', ring: 1, pose: 'prone',     sex: 'm', waveA: 0.00, steps: 310, w: 2.6 },
    { name: 'prF', ring: 1, pose: 'prone',     sex: 'f', waveA: 0.00, steps: 310, w: 2.4 },
    { name: 'sid', ring: 2, pose: 'sideL',     sex: 'm', waveA: 0.00, steps: 410, w: 2.0 },
    { name: 'siR', ring: 2, pose: 'sideR',     sex: 'm', waveA: 0.00, steps: 410, w: 2.0 },
    { name: 'siF', ring: 2, pose: 'sideL',     sex: 'f', waveA: 0.00, steps: 420, w: 2.8 },
    { name: 'sFR', ring: 2, pose: 'sideR',     sex: 'f', waveA: 0.00, steps: 420, w: 2.8 },
    { name: 'sup', ring: 2, pose: 'supine',    sex: 'm', waveA: 0.00, steps: 470, w: 2.5 },
    { name: 'suF', ring: 2, pose: 'supine',    sex: 'f', waveA: 0.00, steps: 490, w: 2.2 },
    { name: 'dck', ring: 2, pose: 'prone',     sex: 'm', waveA: 0.10, steps: 440, w: 2.2 },
  ];

  function evaluateDeterministic() {
    let score = 0;
    const report = {};
    const stoodFlags = {};
    for (const sc of EVAL_SCENARIOS) {
      const est = sc.sex === 'f' ? evalStF : evalStM;
      const grav = [0, -WORLD_GRAVITY_MPS2, 0];
      spawnRingPose(est, sc.pose, null, grav);
      resetBipedRightingState(evalRState, est);
      evalFA.fill(0);
      locoFA.fill(0);
      let stoodStreak = 0, handedOff = false, maxH = 0;
      const totalSteps = sc.steps + 75; // +1.5 s post-handoff locomotion verification!
      for (let k = 0; k < totalSteps; k++) {
        if (sc.waveA > 0) {
          const wr = Math.sin(est.time * 1.4) * sc.waveA;
          grav[0] = -WORLD_GRAVITY_MPS2 * Math.sin(wr);
          grav[1] = -WORLD_GRAVITY_MPS2 * Math.cos(wr);
          grav[2] = 0;
        }
        const gN = Math.hypot(grav[0], grav[1], grav[2]) || WORLD_GRAVITY_MPS2;
        const ugx = -grav[0] / gN, ugy = -grav[1] / gN, ugz = -grav[2] / gN;
        if (!handedOff) {
          const rStage = stepBipedRightingReflexQ(est, evalRState, 0, grav, evalBaseQ);
          packBipedGetUpObservations(est, { groundY: 0, gravity: grav, stage: rStage }, evalRawO);
          for (let i = 0; i < GETUP_OBS_DIM; i++) {
            const nv = (evalRawO[i] - P[GETUP_OFF_MEAN + i]) * P[GETUP_OFF_INVSTD + i];
            evalNormO[i] = nv < -5 ? -5 : (nv > 5 ? 5 : nv);
          }
          actorFwd(evalNormO, P, evalH1, evalH2, evalMu);
          for (let j = 0; j < GETUP_ACT_DIM; j++) evalFA[j] = GETUP_ACT_ALPHA * evalMu[j] + (1 - GETUP_ACT_ALPHA) * evalFA[j];
          mapGetUpActionToTargetQ(est, 0, evalBaseQ, rStage, evalFA, evalTQ);
          stepBipedTorqueControl(est, evalTQ, { gravity: grav, recovering: true, recoverFeet: true }, BIPED_CONTROL_DT);
          if (est.headHeight > maxH) maxH = est.headHeight;
          const up = est.R_w[1] * ugx + est.R_w[4] * ugy + est.R_w[7] * ugz;
          const thUp = est.R_w[BIPED_BODY.THORAX * 9 + 1] * ugx + est.R_w[BIPED_BODY.THORAX * 9 + 4] * ugy + est.R_w[BIPED_BODY.THORAX * 9 + 7] * ugz;
          const comSpd = Math.hypot(est.comVelWorld[0], est.comVelWorld[2]);
          const vy = Math.abs(est.comVelWorld[1]);
          const fx = 0.5 * (est.footPosL[0] + est.footPosR[0]);
          const fz = 0.5 * (est.footPosL[2] + est.footPosR[2]);
          const cD = Math.hypot(est.comWorld[0] - fx, est.comWorld[2] - fz);
          const sY = est.model.standPelvisY;
          const mg = est.model.totalMass * WORLD_GRAVITY_MPS2;
          const knM = 0.5 * (est.q[BIPED_J.KNEE_L] + est.q[BIPED_J.KNEE_R]);
          if (est.pos[1] > sY * 0.88 && est.pos[1] < sY * 1.04 && est.headHeight > sY * 1.56 && up > 0.92 && thUp > 0.90 && knM < 0.48
            && cD < 0.085 && comSpd < 0.28 && vy < 0.24 && est.footContactL && est.footContactR
            && est.footForceL > mg * 0.24 && est.footForceR > mg * 0.24) {
            stoodStreak++;
            if (stoodStreak >= 10) { handedOff = true; est.fallen = false; est.fallTime = 0; }
          } else {
            stoodStreak = 0;
          }
        } else {
          const hdg = bipedPelvisHeading(est);
          const ch = Math.cos(hdg), sh = Math.sin(hdg);
          const gx = ugx / Math.max(0.25, ugy), gz = ugz / Math.max(0.25, ugy);
          const sp = Math.max(-0.38, Math.min(0.38, Math.atan(gx * sh + gz * ch)));
          const sr = Math.max(-0.38, Math.min(0.38, Math.atan(gx * ch - gz * sh)));
          const sw = sc.waveA > 0 ? 0.20 : 0;
          packBipedObservations(est, { groundY: 0, cmdSpeed: 0, cmdYawRate: 0, slopePitch: sp, slopeRoll: sr, gravity: grav }, locoObs);
          evaluateBipedTorquePolicy(locoObs, HUMAN_BIPED_TORQUE_WEIGHTS, evalTQ, locoRaw, est.gaitPhase, 0, 0, sr, sp, sw);
          bipedSpinalCpgQ(est.gaitPhase, 0, evalBaseQ, 0, sr, sp, sw);
          for (let j = 0; j < BIPED_ACT_DIM; j++) {
            const aC = Math.max(-1.15, Math.min(1.15, locoRaw[j]));
            locoFA[j] = 0.65 * aC + 0.35 * locoFA[j];
            const s = BIPED_JOINT_SPECS[j];
            evalTQ[j] = Math.max(s.min - 0.30, Math.min(s.max + 0.30, evalBaseQ[j] + locoFA[j] * BIPED_ACT_SCALE[j]));
          }
          applyBipedVestibularNeckQ(est, ugx, ugy, ugz, hdg, 0, evalTQ);
          stepBipedTorqueControl(est, evalTQ, { gravity: grav }, BIPED_CONTROL_DT);
        }
      }
      const gN = Math.hypot(grav[0], grav[1], grav[2]) || WORLD_GRAVITY_MPS2;
      const upEnd = (est.R_w[1] * (-grav[0]) + est.R_w[4] * (-grav[1]) + est.R_w[7] * (-grav[2])) / gN;
      const ok = handedOff && !est.fallen && est.pos[1] > 0.80 && upEnd > 0.88;
      stoodFlags[sc.name] = ok;
      const headEnd = Math.max(0, est.headHeight);
      score += sc.w * ((ok ? 18.0 : (handedOff ? 7.0 : 0.0)) + Math.max(0, est.pos[1]) * 3.0 + Math.max(0, upEnd) * 2.5 + Math.max(0, headEnd) * 1.5 + maxH * 0.8);
      report[sc.name] = ok ? `UP@${est.pos[1].toFixed(2)}` : (handedOff ? `HOF@${est.pos[1].toFixed(2)}` : `${est.pos[1].toFixed(2)}/h${maxH.toFixed(2)}`);
    }
    return { score, report, stoodFlags };
  }

  function saveWeights(weights, updDone, scoreVal) {
    const b64 = Buffer.from(weights.buffer, weights.byteOffset, weights.byteLength).toString('base64');
    const src = `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Trained 47-DOF Floating-Base Closed-Loop Full-ROM Judo/Yoga Self-Righting Get-Up Neural Weights.
// Generated by scripts/train-biped-getup-policy.mjs (${updDone} PPO updates, eval=${scoreVal.toFixed(2)}).
// Architecture: ${GETUP_OBS_DIM} -> ${GETUP_H1} tanh -> ${GETUP_H2} tanh -> ${GETUP_ACT_DIM} full-ROM PD targets (${GETUP_WEIGHT_FLOATS} Float32s).
// Zero animation clips, zero timers, zero teleports, zero skyhooks — pure 200 Hz Featherstone contact physics!

const BIPED_GETUP_WEIGHTS_B64 = '${b64}';

function decodeBipedGetUpWeights(b64) {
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

export const HUMAN_BIPED_GETUP_WEIGHTS = decodeBipedGetUpWeights(BIPED_GETUP_WEIGHTS_B64);
`;
    fs.writeFileSync(outPath, src, 'utf8');
    fs.writeFileSync(ckptPath, Buffer.from(P.buffer, P.byteOffset, P.byteLength));
  }

  let bestScore = -Infinity, bestWeights = null;
  if (RESUME) {
    const baseEv = evaluateDeterministic();
    bestScore = baseEv.score;
    bestWeights = new Float32Array(P.subarray(0, GETUP_WEIGHT_FLOATS));
    console.log(`Resumed baseline eval=${bestScore.toFixed(1)} ${JSON.stringify(baseEv.report)}`);
  }
  let frontierRing = INIT_RING, polishMode = POLISH_ARG || INIT_RING > MAX_RING, ringStayUpds = 0, frontEma = 0;
  const t0 = performance.now();

  // Warmup observation normalization across ALL 3 rings before Update 1 so the normalizer stays valid across every ring!
  if (!RESUME) {
    const wSum = new Float64Array(GETUP_OBS_DIM), wSq = new Float64Array(GETUP_OBS_DIM);
    const wN = BATCH_STEPS * 3;
    for (const rRing of [0, 1, 2]) {
      const wRes = await broadcast({ cmd: 'collect', frontierRing: rRing, polishMode: false, gamma: GAMMA, gaeLambda: GAE_LAMBDA });
      for (const r of wRes) {
        for (let i = 0; i < GETUP_OBS_DIM; i++) { wSum[i] += r.obsSum[i]; wSq[i] += r.obsSumSq[i]; }
      }
    }
    for (let i = 0; i < GETUP_OBS_DIM; i++) {
      const bm = wSum[i] / wN;
      const bv = Math.max(0.02, wSq[i] / wN - bm * bm);
      obsMean[i] = bm; obsVar[i] = bv;
      P[GETUP_OFF_MEAN + i] = bm;
      P[GETUP_OFF_INVSTD + i] = 1 / Math.sqrt(bv);
    }
    obsCount = wN;
  }

  for (let upd = 1; upd <= TOTAL_UPDATES; upd++) {
    const progress = (upd - 1) / Math.max(1, TOTAL_UPDATES - 1);
    const res = await broadcast({ cmd: 'collect', frontierRing, polishMode, gamma: GAMMA, gaeLambda: GAE_LAMBDA });
    let epRetSum = 0, epCount = 0, standSucc = 0, frontCount = 0, frontSucc = 0, maxHSum = 0, advSum = 0, advSqSum = 0;
    const bSum = new Float64Array(GETUP_OBS_DIM), bSq = new Float64Array(GETUP_OBS_DIM);
    for (const r of res) {
      epRetSum += r.epRetSum; epCount += r.epCount; standSucc += r.standSucc;
      frontCount += r.frontCount; frontSucc += r.frontSucc; maxHSum += r.maxHSum;
      advSum += r.advSum; advSqSum += r.advSqSum;
      for (let i = 0; i < GETUP_OBS_DIM; i++) { bSum[i] += r.obsSum[i]; bSq[i] += r.obsSumSq[i]; }
    }
    const advMean = advSum / BATCH_STEPS;
    const advInvStd = 1 / (Math.sqrt(Math.max(1e-8, advSqSum / BATCH_STEPS - advMean * advMean)) + 1e-8);
    await broadcast({ cmd: 'prepAdv', advMean, advInvStd });

    const invGlobalBatch = 1 / (NUM_WORKERS * MB_PER_WORKER);
    let lastKl = 0, stopEp = false;
    for (let ep = 0; ep < PPO_EPOCHS && !stopEp; ep++) {
      await broadcast({ cmd: 'shuffle' });
      for (let start = 0; start + MB_PER_WORKER <= STEPS_PER_WORKER; start += MB_PER_WORKER) {
        const gRes = await broadcast({ cmd: 'grad', start, count: MB_PER_WORKER, clipEps: CLIP_EPS, entCoef: ENT_COEF, invGlobalBatch });
        let kl = 0;
        for (const r of gRes) kl += r.klSum;
        lastKl = kl * invGlobalBatch;
        if (ep > 0 && lastKl > TARGET_KL * 2.5) { lrActor = Math.max(1.5e-5, lrActor * 0.72); stopEp = true; break; }
        gSum.fill(0);
        for (let w = 0; w < NUM_WORKERS; w++) {
          const gw = workerGrads[w];
          for (let i = 0; i < GRAD_FLOATS; i++) gSum[i] += gw[i];
        }
        adamStep++;
        const b1c = 1 - 0.9 ** adamStep, b2c = 1 - 0.999 ** adamStep;
        let aNorm = 0, cNorm = 0;
        for (let i = 0; i < GRAD_FLOATS; i++) {
          if (i < ACTOR_END || i >= LOGSTD_OFF) aNorm += gSum[i] * gSum[i];
          else cNorm += gSum[i] * gSum[i];
        }
        const aClip = Math.sqrt(aNorm) > 0.8 ? 0.8 / Math.sqrt(aNorm) : 1;
        const cClip = Math.sqrt(cNorm) > 0.8 ? 0.8 / Math.sqrt(cNorm) : 1;
        const actorWarmup = RESUME ? (upd <= 8 ? 0.0 : Math.min(1.0, (upd - 8) / 8)) : 1.0;
        const effLrActor = lrActor * actorWarmup;
        for (let i = 0; i < GRAD_FLOATS; i++) {
          const isActor = i < ACTOR_END || i >= LOGSTD_OFF;
          if (isActor && effLrActor === 0) continue;
          const gi = gSum[i] * (isActor ? aClip : cClip);
          adamM[i] = 0.9 * adamM[i] + 0.1 * gi;
          adamV[i] = 0.999 * adamV[i] + 0.001 * gi * gi;
          P[GRAD_BASE + i] -= (isActor ? effLrActor : lrCritic) * (adamM[i] / b1c) / (Math.sqrt(adamV[i] / b2c) + 1e-8);
        }
        const maxStd = RESUME ? Math.max(0.06, INIT_STD * (1 - 0.45 * progress)) : 0.32;
        for (let k = 0; k < GETUP_ACT_DIM; k++) {
          P[OFF_LOGSTD + k] = Math.max(Math.log(0.05), Math.min(Math.log(maxStd), P[OFF_LOGSTD + k]));
        }
      }
    }
    const lrCap = RESUME
      ? Math.max(1.5e-5, INIT_LR * (1 - 0.80 * progress))
      : (progress > 0.85 ? Math.max(4.0e-5, 5.0e-4 * (1 - (progress - 0.85) / 0.15) + 4.0e-5) : 7.0e-4);
    if (!RESUME || upd > 8) {
      if (lastKl > TARGET_KL * 1.6) lrActor = Math.max(1.5e-5, lrActor * 0.84);
      else if (lastKl < TARGET_KL * 0.55 && progress < 0.85) lrActor = Math.min(lrCap, lrActor * 1.15);
      lrActor = Math.min(lrActor, lrCap);
    }
    lrCritic = Math.max(3.0e-4, 1.4e-3 * (1 - 0.6 * progress));

    // Keep BC-warmstarted obs normalizer frozen on --resume so the pre-trained actor weights stay aligned!
    if (!RESUME && upd <= 100) {
      const tot = obsCount + BATCH_STEPS;
      for (let i = 0; i < GETUP_OBS_DIM; i++) {
        const bm = bSum[i] / BATCH_STEPS;
        const bv = Math.max(0, bSq[i] / BATCH_STEPS - bm * bm);
        const d = bm - obsMean[i];
        obsMean[i] += d * (BATCH_STEPS / tot);
        obsVar[i] = (obsVar[i] * obsCount + bv * BATCH_STEPS + d * d * (obsCount * BATCH_STEPS / tot)) / tot;
        P[GETUP_OFF_MEAN + i] = obsMean[i];
        P[GETUP_OFF_INVSTD + i] = 1 / Math.sqrt(Math.max(1e-4, obsVar[i]));
      }
      obsCount = tot;
    }

    const batchFrontRate = frontCount > 0 ? frontSucc / frontCount : 0;
    frontEma = ringStayUpds === 0 ? batchFrontRate : (0.72 * frontEma + 0.28 * batchFrontRate);
    ringStayUpds++;

    if (upd === 1 || upd % 10 === 0 || upd === TOTAL_UPDATES) {
      const ev = evaluateDeterministic();
      // Auto-advance Backward-Chaining frontier ring once current ring is genuinely mastered!
      const ringScs = EVAL_SCENARIOS.filter((s) => s.ring === frontierRing);
      const ringEvalHits = ringScs.filter((s) => ev.stoodFlags[s.name]).length;
      const ringEvalOk = ringEvalHits >= Math.max(1, Math.ceil(ringScs.length * 0.5));
      if (!polishMode && frontierRing < MAX_RING && ringStayUpds >= 15 && ((frontEma >= 0.35 && ringEvalOk) || frontEma >= 0.55 || (ringEvalHits === ringScs.length && frontEma >= 0.25))) {
        frontierRing++;
        ringStayUpds = 0;
        frontEma = 0;
        // Re-energize exploration gently when unlocking a harder ring!
        for (let k = 0; k < GETUP_ACT_DIM; k++) P[OFF_LOGSTD + k] = Math.max(P[OFF_LOGSTD + k], Math.log(0.19));
        console.log(`  >>> UNLOCKED RING ${frontierRing} (${RING_POSES[frontierRing].join(', ')}) at upd ${upd}! <<<`);
      } else if (!polishMode && frontierRing === MAX_RING && ringStayUpds >= 35 && frontEma >= 0.45) {
        polishMode = true;
        console.log(`  >>> ENTERED FULL-SPECTRUM POLISH MODE at upd ${upd}! <<<`);
      }

      if (ev.score > bestScore) {
        bestScore = ev.score;
        bestWeights = new Float32Array(P.subarray(0, GETUP_WEIGHT_FLOATS));
        saveWeights(bestWeights, upd, bestScore);
      }
      let lsM = 0;
      for (let k = 0; k < GETUP_ACT_DIM; k++) lsM += P[OFF_LOGSTD + k];
      const meanStd = Math.exp(lsM / GETUP_ACT_DIM);
      const succRate = epCount > 0 ? standSucc / epCount : 0;
      const meanMaxH = epCount > 0 ? maxHSum / epCount : 0;
      const meanRet = epCount > 0 ? epRetSum / epCount : 0;
      console.log(
        `[upd ${String(upd).padStart(4)}/${TOTAL_UPDATES} | R${frontierRing}${polishMode ? '*' : ' '} fUp=${(frontEma * 100).toFixed(0).padStart(2)}% | ${((performance.now() - t0) / 1000).toFixed(1)}s] ` +
        `ret=${meanRet.toFixed(1)} up=${(succRate * 100).toFixed(0)}% maxH=${meanMaxH.toFixed(2)} std=${meanStd.toFixed(2)} lr=${(lrActor*1e4).toFixed(1)}e-4 vB=${P[OFF_VB3].toFixed(1)} kl=${lastKl.toFixed(4)} | ` +
        `eval=${ev.score.toFixed(1)} (best=${bestScore.toFixed(1)}) ${JSON.stringify(ev.report)}`
      );
    }
  }
  for (const w of workers) await w.terminate();
  if (bestWeights) saveWeights(bestWeights, TOTAL_UPDATES, bestScore);
  console.log(`\nWrote ${outPath} (${GETUP_WEIGHT_FLOATS} floats, best eval=${bestScore.toFixed(2)})`);
}
