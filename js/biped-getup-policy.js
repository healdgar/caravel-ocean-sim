// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Dedicated 47-DOF Floating-Base Closed-Loop Brainstem Righting Reflex + Neural Residual Get-Up Policy
// (116 -> 128 tanh -> 128 tanh -> 28 biological PD residual targets on top of a zero-timer, state-gated
//  Magnus Labyrinthine & Body-on-Body Judo/Yoga righting reflex — identical architecture to bipedSpinalCpgQ
//  + HUMAN_BIPED_TORQUE_WEIGHTS in js/biped-torque-policy.js!).
//
// 100% pure 200 Hz Featherstone contact physics:
//   ZERO animation clips, ZERO open-loop timers, ZERO root teleports, ZERO skyhooks, ZERO harness!

import {
  BIPED_NUM_JOINTS,
  BIPED_J,
  BIPED_BODY,
  BIPED_JOINT_SPECS,
  BIPED_JOINT_MIRROR_IDX,
  BIPED_JOINT_MIRROR_SIGN,
} from './biped-torque-sim.js';
import { WORLD_GRAVITY_MPS2 } from './world-physics-core.js';

export const GETUP_OBS_DIM = 116;
export const GETUP_H1 = 128;
export const GETUP_H2 = 128;

// 28 full-body self-righting joints: spine(6) + full legs w/ toes(14) + full 3-DOF shoulders & elbows(8)
export const GETUP_JOINT_INDICES = Object.freeze([
  BIPED_J.LUMBAR_PITCH, BIPED_J.LUMBAR_ROLL, BIPED_J.LUMBAR_YAW,
  BIPED_J.THORAX_PITCH, BIPED_J.THORAX_ROLL, BIPED_J.THORAX_YAW,
  BIPED_J.HIP_L_PITCH, BIPED_J.HIP_L_ROLL, BIPED_J.HIP_L_YAW,
  BIPED_J.KNEE_L, BIPED_J.ANKLE_L_PITCH, BIPED_J.ANKLE_L_ROLL, BIPED_J.TOE_L_PITCH,
  BIPED_J.HIP_R_PITCH, BIPED_J.HIP_R_ROLL, BIPED_J.HIP_R_YAW,
  BIPED_J.KNEE_R, BIPED_J.ANKLE_R_PITCH, BIPED_J.ANKLE_R_ROLL, BIPED_J.TOE_R_PITCH,
  BIPED_J.SHOULDER_L_PITCH, BIPED_J.SHOULDER_L_ROLL, BIPED_J.SHOULDER_L_YAW, BIPED_J.ELBOW_L,
  BIPED_J.SHOULDER_R_PITCH, BIPED_J.SHOULDER_R_ROLL, BIPED_J.SHOULDER_R_YAW, BIPED_J.ELBOW_R,
]);
export const GETUP_ACT_DIM = GETUP_JOINT_INDICES.length; // 28

// Per-joint residual authority (rad) for the PPO neural policy around the brainstem righting posture:
// Compact on Stages 0..7 (preserves the verified 9/9 Judo/Yoga righting reflex while allowing wave/jitter polish),
// generous on Stages 8..9 (full closed-loop standing capture, braking, and recovery-balance authority!).
export const GETUP_ACT_SCALE_FLOOR = Object.freeze([
  0.16, 0.16, 0.16,  // lumbar pitch, roll, yaw
  0.16, 0.16, 0.16,  // thorax pitch, roll, yaw
  0.18, 0.18, 0.14, 0.18, 0.16, 0.14, 0.14, // left leg
  0.18, 0.18, 0.14, 0.18, 0.16, 0.14, 0.14, // right leg
  0.20, 0.18, 0.18, 0.18, // left arm
  0.20, 0.18, 0.18, 0.18, // right arm
]);
export const GETUP_ACT_SCALE_STAND = Object.freeze([
  0.42, 0.34, 0.28,  // lumbar
  0.38, 0.32, 0.28,  // thorax
  0.65, 0.42, 0.28, 0.70, 0.48, 0.36, 0.34, // left leg (crisp low-tremor squat/lunge/floor -> calm stand!)
  0.65, 0.42, 0.28, 0.70, 0.48, 0.36, 0.34, // right leg
  0.65, 0.45, 0.35, 0.55, // left arm
  0.65, 0.45, 0.35, 0.55, // right arm
]);

export const GETUP_OFF_MEAN   = 0;
export const GETUP_OFF_INVSTD = GETUP_OFF_MEAN + GETUP_OBS_DIM;
export const GETUP_OFF_W1     = GETUP_OFF_INVSTD + GETUP_OBS_DIM;
export const GETUP_OFF_B1     = GETUP_OFF_W1 + GETUP_OBS_DIM * GETUP_H1;
export const GETUP_OFF_W2     = GETUP_OFF_B1 + GETUP_H1;
export const GETUP_OFF_B2     = GETUP_OFF_W2 + GETUP_H1 * GETUP_H2;
export const GETUP_OFF_W3     = GETUP_OFF_B2 + GETUP_H2;
export const GETUP_OFF_B3     = GETUP_OFF_W3 + GETUP_H2 * GETUP_ACT_DIM;
export const GETUP_WEIGHT_FLOATS = GETUP_OFF_B3 + GETUP_ACT_DIM;

// Smooth biological actuator low-pass factor (50 Hz control ticks)
export const GETUP_ACT_ALPHA = 0.48;

const gClamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

// ============================================================================
// CLOSED-LOOP BRAINSTEM RIGHTING REFLEX (Magnus 1924 Labyrinthine + Body-on-Body)
// Purely state-gated (ZERO timers, ZERO phase clocks!): maps live gravity-relative
// orientation & proprioception smoothly through physics-discovered Judo & Yoga postures:
//   Stage 0/1: Judo Ukemi Roll (Supine/Side -> Chest-Down)
//   Stage 2:   Square Flat Prone (level hips/shoulders & uncross limbs)
//   Stage 3:   Push-Up Tuck (elbows beside ribs, chin up, palms planted)
//   Stage 4:   Yoga High Cobra / Upward-Facing Dog (chest & skull lifted ~0.68 m)
//   Stage 5:   Yoga High Push-Up Plank (pelvis lifted on palms + boots)
//   Stage 6:   Yoga All-Fours Tabletop (knees & shins drawn under hips)
//   Stage 7:   Yoga Upright Seiza / Squat Push (torso upright ~0.95 m, CoM over feet)
//   Stage 8:   Standing Capture Basin (Tadasana — full neural stand/brake authority!)
// ============================================================================

const SYM_GROUPS = [
  [BIPED_J.LUMBAR_PITCH], [BIPED_J.THORAX_PITCH],
  [BIPED_J.HIP_L_PITCH, BIPED_J.HIP_R_PITCH], [BIPED_J.HIP_L_ROLL, BIPED_J.HIP_R_ROLL],
  [BIPED_J.KNEE_L, BIPED_J.KNEE_R], [BIPED_J.ANKLE_L_PITCH, BIPED_J.ANKLE_R_PITCH], [BIPED_J.TOE_L_PITCH, BIPED_J.TOE_R_PITCH],
  [BIPED_J.SHOULDER_L_PITCH, BIPED_J.SHOULDER_R_PITCH], [BIPED_J.SHOULDER_L_ROLL, BIPED_J.SHOULDER_R_ROLL],
  [BIPED_J.SHOULDER_L_YAW, BIPED_J.SHOULDER_R_YAW], [BIPED_J.ELBOW_L, BIPED_J.ELBOW_R],
];
const ASYM_GROUPS = [
  [BIPED_J.LUMBAR_PITCH], [BIPED_J.LUMBAR_ROLL], [BIPED_J.LUMBAR_YAW],
  [BIPED_J.THORAX_PITCH], [BIPED_J.THORAX_ROLL], [BIPED_J.THORAX_YAW],
  [BIPED_J.HIP_L_PITCH], [BIPED_J.HIP_L_ROLL], [BIPED_J.KNEE_L], [BIPED_J.ANKLE_L_PITCH], [BIPED_J.TOE_L_PITCH],
  [BIPED_J.HIP_R_PITCH], [BIPED_J.HIP_R_ROLL], [BIPED_J.KNEE_R], [BIPED_J.ANKLE_R_PITCH], [BIPED_J.TOE_R_PITCH],
  [BIPED_J.SHOULDER_L_PITCH], [BIPED_J.SHOULDER_L_ROLL], [BIPED_J.SHOULDER_L_YAW], [BIPED_J.ELBOW_L],
  [BIPED_J.SHOULDER_R_PITCH], [BIPED_J.SHOULDER_R_ROLL], [BIPED_J.SHOULDER_R_YAW], [BIPED_J.ELBOW_R],
];

// Physics-native Judo & Yoga intermediary joint vectors (normalized [-1, 1] around sp.def)
const REFLEX_PRONE_VEC = [
  -0.7994, -0.6660, -0.9197, -0.3541, 0.3920, 0.1786, 0.6252, -0.6888, -0.0191, -0.2196, 1.0000, // WP0: Push-Up Tuck
  -0.6328, -0.6734, -0.6761, -0.8827, 0.3505, 0.2456, -0.1144, 0.0739, -0.1754, -0.1085, -0.1016, // WP1: High Cobra
   0.9324,  0.0008,  0.0092,  0.1421, -0.0346, 0.1418, -0.2398, 0.7454, 0.2280, 0.9138, -0.7474, // WP2: High Plank
   0.9608,  0.6326,  0.7024, -0.1603, 0.9253, -0.9292, -0.5515, 0.5793, 0.0924, 0.8107, -0.4324, // WP3: All-Fours Tabletop
   0.9455,  0.8716, -0.9681, -0.1777, 0.9687, -0.7879, 0.8754, -0.0855, -0.2202, 0.3920, -0.4741, // WP4: Upright Seiza
   0.2527, -0.1820,  0.7260, -0.9653,  0.7426,  0.9799,  0.7519, -0.9306, 0.2412,  0.6874, -0.8998, // WP5: Foot-Plant Squat Drive
  -0.0341, -0.0959, -0.2171, -0.0810, -0.1185, -0.1690, -0.6404,  0.2642, 0.1848,  0.2592,  0.5423, // WP6: Grounded Tall Stand Catch
];
// Verified closed-loop Nashner Ankle/Hip/Knee-Pause standing capture reflex gains (discovered in 200 Hz Featherstone ABA)
const RISE_GAINS = Object.freeze({
  r5: 0.2202, r6: 0.0925,
  kAnkP: 7.0308, kAnkV: 0.4496,
  kHipP: 1.4029, kHipV: -0.4372,
  kShP: 0.2078,
  kLatA: 1.3013, kLatK: -3.8464, kLatV: 0.3769,
  kPitchD: 1.7500, cBias: -0.0013, kKneeBwd: 3.2520, ySw: 0.4644,
});
const REFLEX_SUP_VEC = [
  -0.5095,  0.1980,  0.6077, -0.1125,  0.5224,  0.4960,  0.3650, -0.5769, -0.0876, -0.5037, -0.0227,
  -0.5321, -0.2590,  0.7875, -1.0000, -0.6928, -0.1899, -0.6795,  0.2029, -0.5277,  0.0137, -0.4835,  0.4580,  0.2711,
   0.2833,  0.3845,  0.5551,  0.0349,  0.2144,  0.8589, -0.4059, -0.8806,  0.7648,  0.1665,  0.3787,
   0.1694, -0.8438, -0.0782,  0.2810,  0.9114, -0.3362,  0.3668,  0.5700, -0.9448, -0.5441,  0.4450,  0.6464, -0.6541,
];

function decodeReflexPose(vec, wpIdx, groups, mirror = false) {
  const q = new Float32Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) q[j] = BIPED_JOINT_SPECS[j].def;
  const base = wpIdx * groups.length;
  for (let g = 0; g < groups.length; g++) {
    const u = gClamp(vec[base + g], -1, 1);
    for (const j of groups[g]) {
      const sp = BIPED_JOINT_SPECS[j];
      q[j] = u >= 0 ? sp.def + u * (sp.max - sp.def) : sp.def + u * (sp.def - sp.min);
    }
  }
  if (mirror) {
    const tmp = new Float32Array(q);
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) q[j] = tmp[BIPED_JOINT_MIRROR_IDX[j]] * BIPED_JOINT_MIRROR_SIGN[j];
  }
  return q;
}

const Q_DEF    = new Float32Array(BIPED_NUM_JOINTS);
for (let j = 0; j < BIPED_NUM_JOINTS; j++) Q_DEF[j] = BIPED_JOINT_SPECS[j].def;
const mirrorPose = (qSrc) => {
  const q = new Float32Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) q[j] = qSrc[BIPED_JOINT_MIRROR_IDX[j]] * BIPED_JOINT_MIRROR_SIGN[j];
  return q;
};
const Q_SUP0_L = decodeReflexPose(REFLEX_SUP_VEC, 0, ASYM_GROUPS, false);
const Q_SUP1_L = decodeReflexPose(REFLEX_SUP_VEC, 1, ASYM_GROUPS, false);
const Q_SUP0_R = decodeReflexPose(REFLEX_SUP_VEC, 0, ASYM_GROUPS, true);
const Q_SUP1_R = decodeReflexPose(REFLEX_SUP_VEC, 1, ASYM_GROUPS, true);
const Q_WP     = [0, 1, 2, 3, 4, 5, 6].map((w) => decodeReflexPose(REFLEX_PRONE_VEC, w, SYM_GROUPS, false));
Q_WP[6][BIPED_J.KNEE_L] = Math.min(0.40, Q_WP[6][BIPED_J.KNEE_L]);
Q_WP[6][BIPED_J.KNEE_R] = Math.min(0.40, Q_WP[6][BIPED_J.KNEE_R]);

// Textbook Judo / PT supine-to-prone log-roll: bottom arm extended straight overhead (never traps ribcage!),
// top elbow/foot push off floor while twisting spine toward belly!
const Q_LOG_L = new Float32Array(Q_DEF);
Q_LOG_L[BIPED_J.SHOULDER_L_PITCH] = 2.80; Q_LOG_L[BIPED_J.SHOULDER_L_ROLL] = 0.0;  Q_LOG_L[BIPED_J.ELBOW_L] = 0.05;
Q_LOG_L[BIPED_J.SHOULDER_R_PITCH] = -0.80; Q_LOG_L[BIPED_J.SHOULDER_R_ROLL] = 1.50; Q_LOG_L[BIPED_J.SHOULDER_R_YAW] = 0.90; Q_LOG_L[BIPED_J.ELBOW_R] = 0.20;
Q_LOG_L[BIPED_J.HIP_R_PITCH] = -0.50; Q_LOG_L[BIPED_J.HIP_R_ROLL] = -0.36; Q_LOG_L[BIPED_J.KNEE_R] = 2.20;
Q_LOG_L[BIPED_J.LUMBAR_YAW] = 0.60; Q_LOG_L[BIPED_J.THORAX_YAW] = 0.60; Q_LOG_L[BIPED_J.LUMBAR_ROLL] = 0.40; Q_LOG_L[BIPED_J.THORAX_ROLL] = 0.40;
const Q_LOG_R = mirrorPose(Q_LOG_L);

// Clear-chest flop onto stomach: bottom arm straight overhead (+2.80 so nothing traps ribcage), top arm behind back, legs straight!
const Q_FLOP_L = new Float32Array(Q_DEF);
Q_FLOP_L[BIPED_J.SHOULDER_L_PITCH] = 2.80; Q_FLOP_L[BIPED_J.SHOULDER_L_ROLL] = 0.05; Q_FLOP_L[BIPED_J.ELBOW_L] = 0.05;
Q_FLOP_L[BIPED_J.SHOULDER_R_PITCH] = -0.35; Q_FLOP_L[BIPED_J.SHOULDER_R_ROLL] = 1.35; Q_FLOP_L[BIPED_J.ELBOW_R] = 0.15;
Q_FLOP_L[BIPED_J.HIP_R_PITCH] = 0.05; Q_FLOP_L[BIPED_J.HIP_R_ROLL] = 0.12; Q_FLOP_L[BIPED_J.KNEE_R] = 0.10;
Q_FLOP_L[BIPED_J.HIP_L_PITCH] = 0.05; Q_FLOP_L[BIPED_J.HIP_L_ROLL] = 0.12; Q_FLOP_L[BIPED_J.KNEE_L] = 0.10;
const Q_FLOP_R = mirrorPose(Q_FLOP_L);

// T-pose arm-clearing flat-prone alignment: arms swept wide out from under chest so sternum settles flush level!
const Q_FLAT = new Float32Array(Q_DEF);
Q_FLAT[BIPED_J.SHOULDER_L_ROLL] = 1.35; Q_FLAT[BIPED_J.SHOULDER_R_ROLL] = 1.35;
Q_FLAT[BIPED_J.SHOULDER_L_PITCH] = -0.25; Q_FLAT[BIPED_J.SHOULDER_R_PITCH] = -0.25;
Q_FLAT[BIPED_J.ELBOW_L] = 0.15; Q_FLAT[BIPED_J.ELBOW_R] = 0.15;
Q_FLAT[BIPED_J.HIP_L_ROLL] = 0.12; Q_FLAT[BIPED_J.HIP_R_ROLL] = 0.12;
Q_FLAT[BIPED_J.KNEE_L] = 0.10; Q_FLAT[BIPED_J.KNEE_R] = 0.10;

export function createBipedRightingState() {
  return {
    stage: -1,
    rollDir: 0,
    qFilt: new Float32Array(Q_DEF),
  };
}

export function resetBipedRightingState(rState, st = null) {
  if (!rState) return;
  rState.stage = -1;
  rState.rollDir = 0;
  if (st) {
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) rState.qFilt[j] = st.q[j];
  } else {
    rState.qFilt.set(Q_DEF);
  }
}

/**
 * Evaluate the 100% zero-timer, state-gated closed-loop brainstem righting reflex for one 50 Hz control tick.
 * Advances strictly when live physical posture milestones are achieved; smoothly vector-slews `rState.qFilt`
 * so all joints arrive in exact biological coordination and applies closed-loop vestibular roll leveling
 * across Cobra -> Plank -> Tabletop -> Seiza. In Stage 8 (Standing Capture Basin), outputs stateless Q_DEF
 * directly (zero slew lag, 100% Markovian) so the neural policy has instant standing/braking authority.
 */
export function stepBipedRightingReflexQ(st, rState, groundY = 0, gravity = null, outBaseQ = new Float32Array(BIPED_NUM_JOINTS)) {
  let ugx = 0, ugy = 1, ugz = 0;
  if (gravity) {
    const gn = Math.hypot(gravity[0], gravity[1], gravity[2]);
    if (gn > 1e-3) { ugx = -gravity[0] / gn; ugy = -gravity[1] / gn; ugz = -gravity[2] / gn; }
  }
  const R = st.R_w, to = BIPED_BODY.THORAX * 9;
  const thUp = R[to + 1] * ugx + R[to + 4] * ugy + R[to + 7] * ugz;
  const chestUp = R[to + 2] * ugx + R[to + 5] * ugy + R[to + 8] * ugz;
  const sideX = R[to + 0] * ugx + R[to + 3] * ugy + R[to + 6] * ugz;
  const pelvSideX = R[0] * ugx + R[3] * ugy + R[6] * ugz;
  const pelvH = st.pos[1] - groundY;
  const headH = st.headHeight - groundY;
  const shPM = 0.5 * (st.q[BIPED_J.SHOULDER_L_PITCH] + st.q[BIPED_J.SHOULDER_R_PITCH]);
  const elbM = 0.5 * (st.q[BIPED_J.ELBOW_L] + st.q[BIPED_J.ELBOW_R]);
  const kneeM = 0.5 * (st.q[BIPED_J.KNEE_L] + st.q[BIPED_J.KNEE_R]);
  const hipM = 0.5 * (st.q[BIPED_J.HIP_L_PITCH] + st.q[BIPED_J.HIP_R_PITCH]);
  const angSpd = Math.hypot(st.v0[0], st.v0[1], st.v0[2]);
  const fx = 0.5 * (st.footPosL[0] + st.footPosR[0]);
  const fz = 0.5 * (st.footPosL[2] + st.footPosR[2]);
  const cD = Math.hypot(st.comWorld[0] - fx, st.comWorld[2] - fz);
  const curStage = rState.stage;

  // Initialize qFilt from live joint state on first tick after reset
  if (curStage < 0) {
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) rState.qFilt[j] = st.q[j];
    rState.rollDir = 0;
  }

  let nextStage = 3;
  let targetQ = Q_WP[0];
  let rate = 0.38;

  // Stage 8/9: Standing Capture Basin (Stage 8 = WP5 Foot-Plant Squat Drive; Stage 9 = WP6 Grounded Tall Stand + Nashner Balance!)
  // Once inside Stage 8/9, STAY in Stage 8/9 unless genuinely collapsed flat back to the floor (never mid-rise snap-back!).
  const sY = st.model.standPelvisY;
  if ((cD < 0.25 && headH > 0.85 && thUp > 0.88)
    || (cD < 0.24 && pelvH > 0.54)
    || (curStage >= 8 && (pelvH > 0.24 || headH > 0.58))) {
    const pelvUp = R[1] * ugx + R[4] * ugy + R[7] * ugz;
    if (curStage < 8) {
      // Entering Standing Capture Basin: initialize slew from live joint state for zero jerk!
      for (let j = 0; j < BIPED_NUM_JOINTS; j++) rState.qFilt[j] = st.q[j];
      nextStage = (pelvH > sY * 0.58 && (st.footContactL || st.footContactR)) ? 9 : 8;
    } else if (curStage === 8) {
      if ((pelvH > sY * RISE_GAINS.ySw && (st.footContactL || st.footContactR) && cD < 0.30)
        || (pelvH > sY * 0.68 && pelvUp > 0.78)) {
        nextStage = 9;
      } else {
        nextStage = 8;
      }
    } else {
      nextStage = 9;
    }
    rState.stage = nextStage;
    rState.rollDir = 0;
    const riseTarget = nextStage === 8 ? Q_WP[5] : Q_WP[6];
    const riseRate = nextStage === 8 ? RISE_GAINS.r5 : RISE_GAINS.r6;
    const qF = rState.qFilt;
    let maxD = 0;
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) { const d = Math.abs(riseTarget[j] - qF[j]); if (d > maxD) maxD = d; }
    const frac = maxD > 1e-5 ? Math.min(1.0, riseRate / maxD) : 1.0;
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) { qF[j] += (riseTarget[j] - qF[j]) * frac; outBaseQ[j] = qF[j]; }

    // Closed-loop Nashner Ankle + Hip + Knee-Pause + Vestibular Standing Capture Reflex (100% zero-timer!)
    const hdg = Math.atan2(R[2], R[8]);
    const ch = Math.cos(hdg), sh = Math.sin(hdg);
    const dx = st.comWorld[0] - fx, dz = st.comWorld[2] - fz;
    const comFwd = dx * sh + dz * ch;
    const comLat = dx * ch - dz * sh;
    const vFwd = st.comVelWorld[0] * sh + st.comVelWorld[2] * ch;
    const vLat = st.comVelWorld[0] * ch - st.comVelWorld[2] * sh;
    const standW = gClamp((pelvH - sY * 0.36) / (sY * 0.28), 0, 1);
    const addClamp = (j, d) => { const sp = BIPED_JOINT_SPECS[j]; outBaseQ[j] = gClamp(outBaseQ[j] + d, sp.min, sp.max); };
    if (standW > 0) {
      const ugn = Math.max(0.25, ugy);
      const gx = ugx / ugn, gz = ugz / ugn;
      const gFwd = gx * sh + gz * ch;
      const gLat = gx * ch - gz * sh;
      const pelvFwd = -(R[2] * ugx + R[5] * ugy + R[8] * ugz);
      const hPend = 0.72 * pelvH;
      const waveMag = Math.hypot(gFwd, gLat);
      // Anthropometric CoM-over-arch equilibrium shift: shorter torso relative to leg length shifts
      // optimal plantar arch balance point slightly forward (~+2.0 cm for 0.34 m torso vs 0.39 m torso).
      const torsoLen = st.model.bodies[4].offset[1] + st.model.bodies[7].offset[1];
      const cBiasEff = RISE_GAINS.cBias + gClamp((0.392 - torsoLen) * 0.30, -0.015, 0.025);
      const errFwd = (comFwd - cBiasEff) + RISE_GAINS.kAnkV * vFwd - gFwd * hPend;
      const bwdSave = (pelvH > sY * 0.62) ? Math.max(0, -errFwd) : 0;
      const dAnk = standW * (-RISE_GAINS.kAnkP * errFwd);
      const dHip = standW * (-RISE_GAINS.kHipP * (comFwd - cBiasEff - gFwd * hPend) - RISE_GAINS.kHipV * vFwd - RISE_GAINS.kPitchD * pelvFwd + RISE_GAINS.kKneeBwd * 0.7 * bwdSave);
      const dSh  = standW * (-RISE_GAINS.kShP * errFwd + RISE_GAINS.kKneeBwd * 1.1 * bwdSave);
      addClamp(BIPED_J.ANKLE_L_PITCH, dAnk); addClamp(BIPED_J.ANKLE_R_PITCH, dAnk);
      addClamp(BIPED_J.HIP_L_PITCH, dHip);   addClamp(BIPED_J.HIP_R_PITCH, dHip);
      addClamp(BIPED_J.KNEE_L, standW * RISE_GAINS.kKneeBwd * bwdSave);
      addClamp(BIPED_J.KNEE_R, standW * RISE_GAINS.kKneeBwd * bwdSave);
      addClamp(BIPED_J.LUMBAR_PITCH, -standW * RISE_GAINS.kPitchD * 0.45 * pelvFwd + standW * RISE_GAINS.kKneeBwd * 0.35 * bwdSave);
      addClamp(BIPED_J.SHOULDER_L_PITCH, dSh); addClamp(BIPED_J.SHOULDER_R_PITCH, dSh);

      const errLat = comLat + RISE_GAINS.kLatV * vLat - gLat * hPend;
      const seaStance = Math.min(0.16, waveMag * 0.85);
      addClamp(BIPED_J.ANKLE_L_ROLL, +standW * RISE_GAINS.kLatA * errLat);
      addClamp(BIPED_J.ANKLE_R_ROLL, -standW * RISE_GAINS.kLatA * errLat);
      addClamp(BIPED_J.KNEE_L,       +standW * RISE_GAINS.kLatK * errLat);
      addClamp(BIPED_J.KNEE_R,       -standW * RISE_GAINS.kLatK * errLat);
      addClamp(BIPED_J.HIP_L_ROLL,   0.08 + seaStance + standW * 0.65 * errLat);
      addClamp(BIPED_J.HIP_R_ROLL,   0.08 + seaStance - standW * 0.65 * errLat);
    }
    const tilt = 0.55 * sideX + 0.45 * pelvSideX + 0.12 * st.v0[2];
    addClamp(BIPED_J.LUMBAR_ROLL, +0.45 * tilt);
    addClamp(BIPED_J.THORAX_ROLL, +0.45 * tilt);
    return nextStage;
  }

  if (pelvH < 0.44 && headH < 0.44 && chestUp > (curStage >= 3 ? -0.35 : -0.78)) {
    // Stage 0/1: Lying on back or side -> downhill Judo Ukemi Log-Roll onto chest (never traps bottom arm!)
    const bias = 0.5 * pelvSideX + 0.5 * sideX;
    if (curStage > 1 || curStage < 0 || rState.rollDir === 0) {
      rState.rollDir = bias > 0.06 ? 1 : -1;
    }
    const rollRight = rState.rollDir > 0;
    const rightDown = bias > 0;
    const Q0 = rollRight ? Q_SUP0_R : Q_SUP0_L;
    const Q1 = rollRight ? Q_SUP1_R : Q_SUP1_L;
    const kDrive = rollRight ? st.q[BIPED_J.KNEE_L] : st.q[BIPED_J.KNEE_R];
    if (chestUp < -0.30) {
      // Past 90 deg onto belly -> keep bottom arm overhead & lift top arm behind back so chest drops flush flat!
      nextStage = 1; targetQ = rightDown ? Q_FLOP_R : Q_FLOP_L; rate = 1.80;
    } else if ((Math.abs(sideX) > 0.35 || Math.abs(pelvSideX) > 0.72) && (curStage === 1 || chestUp < 0.75)) {
      // On side or tilted past 20 deg -> textbook overhead-arm Judo floor-push roll!
      nextStage = 1; targetQ = rightDown ? Q_LOG_R : Q_LOG_L; rate = 1.80;
    } else if (curStage === 0) {
      if (chestUp > 0.65 && kDrive < 1.65) { nextStage = 0; targetQ = Q0; rate = 0.28; }
      else { nextStage = 1; targetQ = Q1; rate = 0.16; }
    } else if (curStage === 1) {
      if (chestUp > 0.90 && Math.abs(pelvSideX) < 0.55) { nextStage = 0; targetQ = Q0; rate = 0.28; }
      else { nextStage = 1; targetQ = Q1; rate = 0.16; }
    } else {
      nextStage = 0; targetQ = Q0; rate = 0.28;
    }
  } else {
    rState.rollDir = 0;
    if (curStage <= 2 && (Math.abs(sideX) > 0.14 || Math.abs(pelvSideX) > 0.16 || chestUp > -0.92 || angSpd > 0.35)) {
      // Stage 2: T-pose arm-clearing flat-prone alignment so chest settles flush & level before Push-Up Tuck!
      nextStage = 2; targetQ = Q_FLAT; rate = 1.80;
    } else if ((curStage === 7 && (pelvH > 0.16 || headH > 0.30))
      || (curStage === 6 && pelvH > 0.34 && kneeM > 2.08 && hipM > 1.32 && cD < 0.68)) {
      // Stage 7: WP4 Upright Seiza / Squat Push
      nextStage = 7; targetQ = Q_WP[4]; rate = 0.12;
    } else if ((curStage === 6 && (pelvH > 0.20 || headH > 0.30))
      || (curStage === 5 && pelvH > 0.37 && shPM > 1.48)) {
      // Stage 6: WP3 All-Fours Tabletop
      nextStage = 6; targetQ = Q_WP[3]; rate = 0.10;
    } else if ((curStage === 5 && headH > 0.24)
      || (curStage === 4 && headH > 0.62 && thUp > 0.85 && elbM < 0.45)) {
      // Stage 5: WP2 High Push-Up Plank
      nextStage = 5; targetQ = Q_WP[2]; rate = 0.10;
    } else if ((curStage === 4 && headH > 0.22)
      || (curStage === 3 && shPM < -0.58 && elbM > 2.25 && kneeM > 0.85 && headH > 0.30 && thUp > 0.50 && angSpd < 0.75)) {
      // Stage 4: WP1 Yoga High Cobra / Upward-Facing Dog
      nextStage = 4; targetQ = Q_WP[1]; rate = 0.10;
    } else {
      // Stage 3: WP0 Push-Up Tuck
      nextStage = 3; targetQ = Q_WP[0]; rate = 0.38;
    }
  }

  rState.stage = nextStage;
  // Vector-coordinated muscle slew: all joints reach the next Judo/Yoga posture in exact biological sync!
  const qF = rState.qFilt;
  let maxD = 0;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    const d = Math.abs(targetQ[j] - qF[j]);
    if (d > maxD) maxD = d;
  }
  const frac = maxD > 1e-5 ? Math.min(1.0, rate / maxD) : 1.0;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    qF[j] += (targetQ[j] - qF[j]) * frac;
    outBaseQ[j] = qF[j];
  }

  // Closed-loop vestibular roll leveling across Cobra -> High Plank -> Tabletop -> Seiza:
  // widens palm/knee stance for sea-legs stability and pushes downhill elbow/shoulder/hip/spine to stay level!
  if (nextStage >= 4 && nextStage <= 7) {
    const tilt = 0.60 * sideX + 0.40 * pelvSideX + 0.14 * st.v0[2];
    const addClamp = (j, d) => {
      const sp = BIPED_JOINT_SPECS[j];
      outBaseQ[j] = gClamp(outBaseQ[j] + d, sp.min, sp.max);
    };
    if (nextStage >= 4 && nextStage <= 6) {
      addClamp(BIPED_J.SHOULDER_L_ROLL, 0.24);
      addClamp(BIPED_J.SHOULDER_R_ROLL, 0.24);
    }
    if (nextStage >= 5 && nextStage <= 7) {
      addClamp(BIPED_J.HIP_L_ROLL, 0.20);
      addClamp(BIPED_J.HIP_R_ROLL, 0.20);
    }
    addClamp(BIPED_J.ELBOW_L, +2.4 * tilt);
    addClamp(BIPED_J.ELBOW_R, -2.4 * tilt);
    addClamp(BIPED_J.SHOULDER_R_ROLL, +1.4 * Math.max(0, tilt));
    addClamp(BIPED_J.SHOULDER_L_ROLL, +1.4 * Math.max(0, -tilt));
    addClamp(BIPED_J.HIP_L_PITCH, -0.5 * tilt);
    addClamp(BIPED_J.HIP_R_PITCH, +0.5 * tilt);
    addClamp(BIPED_J.HIP_R_ROLL, +1.2 * Math.max(0, tilt));
    addClamp(BIPED_J.HIP_L_ROLL, +1.2 * Math.max(0, -tilt));
    addClamp(BIPED_J.LUMBAR_ROLL, +0.5 * tilt);
    addClamp(BIPED_J.THORAX_ROLL, +0.5 * tilt);
  }

  // Flat-palm wrist & clavicle bracing reflex while hands are supporting weight near the floor
  const brace = gClamp((0.82 - pelvH) / 0.24, 0, 1);
  if (brace > 0) {
    outBaseQ[BIPED_J.CLAVICLE_L_PROTRACT] = BIPED_JOINT_SPECS[BIPED_J.CLAVICLE_L_PROTRACT].def + 0.24 * brace;
    outBaseQ[BIPED_J.CLAVICLE_R_PROTRACT] = BIPED_JOINT_SPECS[BIPED_J.CLAVICLE_R_PROTRACT].def + 0.24 * brace;
    outBaseQ[BIPED_J.WRIST_L_PITCH] = BIPED_JOINT_SPECS[BIPED_J.WRIST_L_PITCH].def * (1 - brace) + (-0.72) * brace;
    outBaseQ[BIPED_J.WRIST_R_PITCH] = BIPED_JOINT_SPECS[BIPED_J.WRIST_R_PITCH].def * (1 - brace) + (-0.72) * brace;
  }
  return nextStage;
}

/**
 * Pack 116-dim pure yaw-invariant full-body proprioceptive + contact + 3D foot/hand + righting-stage observations.
 */
export function packBipedGetUpObservations(st, { groundY = 0, gravity = null, stage = 8 } = {}, out = new Float32Array(GETUP_OBS_DIM)) {
  let ugx = 0, ugy = 1, ugz = 0;
  if (gravity) {
    const gn = Math.hypot(gravity[0], gravity[1], gravity[2]);
    if (gn > 1e-3) { ugx = -gravity[0] / gn; ugy = -gravity[1] / gn; ugz = -gravity[2] / gn; }
  }
  const R = st.R_w;
  const mg = st.model.totalMass * WORLD_GRAVITY_MPS2;
  const pelvH = st.pos[1] - groundY;
  const headH = st.headHeight - groundY;
  out[0] = gClamp(pelvH - 0.50, -0.8, 1.0);
  out[1] = gClamp(headH - 0.85, -1.0, 1.2);
  out[2] = gClamp(st.nonFootContactForce / mg, 0, 2.5);
  // Felt vertical in pelvis frame
  out[3] = R[0] * ugx + R[3] * ugy + R[6] * ugz;
  out[4] = R[1] * ugx + R[4] * ugy + R[7] * ugz;
  out[5] = R[2] * ugx + R[5] * ugy + R[8] * ugz;
  // Felt vertical in thorax frame (out[8] = chestUp: +1 supine, -1 prone!)
  const to = BIPED_BODY.THORAX * 9;
  out[6] = R[to + 0] * ugx + R[to + 3] * ugy + R[to + 6] * ugz;
  out[7] = R[to + 1] * ugx + R[to + 4] * ugy + R[to + 7] * ugz;
  out[8] = R[to + 2] * ugx + R[to + 5] * ugy + R[to + 8] * ugz;
  // Pelvis spatial linear & angular velocities in pelvis body frame
  out[9]  = gClamp(st.v0[3] / 4.0, -2.5, 2.5);
  out[10] = gClamp(st.v0[4] / 4.0, -2.5, 2.5);
  out[11] = gClamp(st.v0[5] / 4.0, -2.5, 2.5);
  out[12] = gClamp(st.v0[0] / 6.0, -2.5, 2.5);
  out[13] = gClamp(st.v0[1] / 6.0, -2.5, 2.5);
  out[14] = gClamp(st.v0[2] / 6.0, -2.5, 2.5);

  const specs = BIPED_JOINT_SPECS;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    out[15 + j] = gClamp(st.q[j] - specs[j].def, -2.6, 2.6);
    out[56 + j] = gClamp(st.qd[j] / 10.0, -2.5, 2.5);
  }
  out[97]  = st.footContactL ? 1.0 : 0.0;
  out[98]  = st.footContactR ? 1.0 : 0.0;
  out[99]  = gClamp(st.footForceL / mg, 0, 2.5);
  out[100] = gClamp(st.footForceR / mg, 0, 2.5);
  out[101] = st.palmContactL ? 1.0 : 0.0;
  out[102] = st.palmContactR ? 1.0 : 0.0;

  // Yaw-invariant 3D foot & hand vectors expressed in pelvis body frame R^T * (p - pos)
  const px = st.pos[0], py = st.pos[1], pz = st.pos[2];
  const writeRel = (slot, p) => {
    const dx = p[0] - px, dy = p[1] - py, dz = p[2] - pz;
    out[slot + 0] = gClamp(R[0] * dx + R[3] * dy + R[6] * dz, -1.5, 1.5);
    out[slot + 1] = gClamp(R[1] * dx + R[4] * dy + R[7] * dz, -1.5, 1.5);
    out[slot + 2] = gClamp(R[2] * dx + R[5] * dy + R[8] * dz, -1.5, 1.5);
  };
  writeRel(103, st.footPosL);
  writeRel(106, st.footPosR);
  writeRel(109, st.handPosL);
  writeRel(112, st.handPosR);
  out[115] = gClamp(stage / 9.0, 0, 1);
  return out;
}

/**
 * Combine the zero-timer brainstem righting posture `baseQ` with the 28-DOF PPO neural residual `filtAct`
 * clamped cleanly to each joint's true human anatomical ROM.
 */
export function mapGetUpActionToTargetQ(st, groundY, baseQ, stage, filtAct, outTargetQ) {
  const specs = BIPED_JOINT_SPECS;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) outTargetQ[j] = baseQ[j];
  // Stages 0..7 execute the verified 100% zero-timer Judo/Yoga righting reflex cleanly with zero residual drift;
  // Stages 8..9 hand full closed-loop standing-capture, braking, wave-balance, and sex-adaptation authority to the MLP!
  if (stage < 8) return outTargetQ;
  const scales = GETUP_ACT_SCALE_STAND;
  for (let k = 0; k < GETUP_ACT_DIM; k++) {
    const jIdx = GETUP_JOINT_INDICES[k];
    const sp = specs[jIdx];
    const a = gClamp(filtAct[k], -1.0, 1.0);
    outTargetQ[jIdx] = gClamp(baseQ[jIdx] + a * scales[k], sp.min, sp.max);
  }
  return outTargetQ;
}

const gNorm = new Float32Array(GETUP_OBS_DIM);
const gH1 = new Float32Array(GETUP_H1);
const gH2 = new Float32Array(GETUP_H2);

/**
 * Evaluate the 116 -> 128 -> 128 -> 28 closed-loop neural get-up residual policy (zero heap allocs).
 */
export function evaluateBipedGetUpPolicy(obs, weights, outRawAct) {
  for (let i = 0; i < GETUP_OBS_DIM; i++) {
    const v = (obs[i] - weights[GETUP_OFF_MEAN + i]) * weights[GETUP_OFF_INVSTD + i];
    gNorm[i] = v < -5 ? -5 : (v > 5 ? 5 : v);
  }
  for (let j = 0; j < GETUP_H1; j++) {
    let sum = weights[GETUP_OFF_B1 + j];
    const row = GETUP_OFF_W1 + j * GETUP_OBS_DIM;
    for (let i = 0; i < GETUP_OBS_DIM; i++) sum += weights[row + i] * gNorm[i];
    gH1[j] = Math.tanh(sum);
  }
  for (let j = 0; j < GETUP_H2; j++) {
    let sum = weights[GETUP_OFF_B2 + j];
    const row = GETUP_OFF_W2 + j * GETUP_H1;
    for (let i = 0; i < GETUP_H1; i++) sum += weights[row + i] * gH1[i];
    gH2[j] = Math.tanh(sum);
  }
  for (let k = 0; k < GETUP_ACT_DIM; k++) {
    let sum = weights[GETUP_OFF_B3 + k];
    const row = GETUP_OFF_W3 + k * GETUP_H2;
    for (let j = 0; j < GETUP_H2; j++) sum += weights[row + j] * gH2[j];
    outRawAct[k] = Math.tanh(sum);
  }
  return outRawAct;
}
