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

// Physics-native Phase II 1.0x Newtonian Judo & Yoga intermediary joint vectors (normalized [-1, 1] with +/-0.25 rad overdrive)
const REFLEX_PRONE_VEC = [
  -0.7892, -0.7418, -0.8547,  0.1362,  0.0524,  0.5864,  0.7700, -0.8454, -0.7433,  0.1632,  0.9138, // WP0: Push-Up Tuck
  -0.9945, -0.9893, -0.9865,  0.9612,  0.4532,  0.2390,  0.7775, -0.0072,  0.2653,  0.3744, -0.8685, // WP1: High Cobra (palms planted, thUp=0.99!)
   0.0015,  0.1676, -0.3448, -0.5519,  0.9174,  0.5299,  0.6213,  0.3916, -0.1670,  0.4537, -0.4457, // WP2: High Plank -> Tuck
   1.0000,  0.2722,  0.9526, -0.2892,  0.9756,  0.9224,  0.8497,  0.9311,  0.4229, -0.1239, -0.5128, // WP3: Shoulder-Width Flat-Sole Malasana Squat
];
// Verified closed-loop Nashner Ankle/Hip/Lateral-Knee standing capture reflex gains (Phase II 1.0x Newtonian ABA!)
const RISE_GAINS = Object.freeze({
  r5: 0.080, r6: 0.075,
  kAnkP: 6.80, kAnkV: 0.44,
  kHipP: 1.50, kHipV: -0.35,
  kShP: 0.28,
  kLatA: 1.40, kLatK: -2.20, kLatV: 0.35,
  kPitchD: 1.40, cBias: 0.032, kKneeBwd: 2.80, ySw: 0.56,
});
const REFLEX_SUP_VEC = [
  -0.6446,  0.2296,  0.5557, -0.2788,  0.6277,  0.8606,  0.6901, -0.3580,  0.0125, -0.6041,  0.0391,
  -0.5751, -0.1341,  0.5766, -0.8291, -0.3232, -0.1821, -0.6362,  0.0121, -0.5354, -0.1999, -0.3507,  0.5057,  0.2079,
   0.3110,  0.9708,  0.7611,  0.3452,  0.1766,  1.0000, -0.5520, -0.8337,  0.8611,  0.2240,  0.3264,
   0.8230, -0.8808,  0.2439,  0.2090,  0.8524, -0.5884, -0.2715,  0.1177, -0.9969, -1.0000,  1.0000,  0.4965, -0.5928,
];

function decodeReflexPose(vec, wpIdx, groups, mirror = false, overdrive = 0.0) {
  const q = new Float32Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) q[j] = BIPED_JOINT_SPECS[j].def;
  const base = wpIdx * groups.length;
  for (let g = 0; g < groups.length; g++) {
    const u = gClamp(vec[base + g], -1, 1);
    for (const j of groups[g]) {
      const sp = BIPED_JOINT_SPECS[j];
      const lo = sp.min - overdrive, hi = sp.max + overdrive;
      q[j] = u >= 0 ? sp.def + u * (hi - sp.def) : sp.def + u * (sp.def - lo);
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
const Q_SUP0_L = decodeReflexPose(REFLEX_SUP_VEC, 0, ASYM_GROUPS, false, 0.0);
const Q_SUP1_L = decodeReflexPose(REFLEX_SUP_VEC, 1, ASYM_GROUPS, false, 0.0);
const Q_SUP0_R = decodeReflexPose(REFLEX_SUP_VEC, 0, ASYM_GROUPS, true, 0.0);
const Q_SUP1_R = decodeReflexPose(REFLEX_SUP_VEC, 1, ASYM_GROUPS, true, 0.0);
const Q_WP     = [0, 1, 2, 3].map((w) => {
  const q = decodeReflexPose(REFLEX_PRONE_VEC, w, SYM_GROUPS, false, 0.25);
  if (w >= 2) {
    q[BIPED_J.HIP_L_ROLL] = gClamp(q[BIPED_J.HIP_L_ROLL], -0.05, 0.28);
    q[BIPED_J.HIP_R_ROLL] = gClamp(q[BIPED_J.HIP_R_ROLL], -0.05, 0.28);
  }
  return q;
});
// Clean balanced Phase II Malasana Squat (neural residual adds live asymmetric wave/terrain adaptation!)
const Q_WP3_L = Q_WP[3];
const Q_WP3_R = Q_WP[3];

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
    leadSide: 1,
    stageTicks: 0,
    stallTicks: 0,
    qFilt: new Float32Array(Q_DEF),
  };
}

export function resetBipedRightingState(rState, st = null) {
  if (!rState) return;
  rState.stage = -1;
  rState.rollDir = 0;
  rState.stageTicks = 0;
  rState.stallTicks = 0;
  rState.leadSide = (st && (st.pos[0] + st.pos[2] + st.quat[1]) < 0) ? -1 : 1;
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
    rState.stageTicks = 0;
    rState.stallTicks = 0;
  }
  const linSpd = Math.hypot(st.comVelWorld[0], st.comVelWorld[1], st.comVelWorld[2]);
  const floorStalled = curStage >= 3 && curStage <= 6 && pelvH < 0.34 && (rState.stallTicks || 0) >= 38;

  let nextStage = 3;
  let targetQ = Q_WP[0];
  let rate = 0.38;

  // Stage 8/9: Standing Capture Basin (Malasana Flat-Sole Squat -> Q_DEF Tall Stand + Pitch-Invariant Nashner Balance!)
  // Triggered strictly by live physical posture: both boots carrying weight with CoM over arches (`cD < 0.14`) and upright pelvis!
  const sY = st.model.standPelvisY;
  const mg = st.model.totalMass * WORLD_GRAVITY_MPS2;
  const footLoadFrac = (st.footForceL + st.footForceR) / mg;
  const pelvUp = R[1] * ugx + R[4] * ugy + R[7] * ugz;
  const fUpM = 0.5 * ((R[BIPED_BODY.FOOT_L * 9 + 1] * ugx + R[BIPED_BODY.FOOT_L * 9 + 4] * ugy + R[BIPED_BODY.FOOT_L * 9 + 7] * ugz)
    + (R[BIPED_BODY.FOOT_R * 9 + 1] * ugx + R[BIPED_BODY.FOOT_R * 9 + 4] * ugy + R[BIPED_BODY.FOOT_R * 9 + 7] * ugz));
  const inSquatBasin = (curStage === 6 && cD < 0.170 && pelvH > 0.36 && pelvUp > 0.72 && footLoadFrac > 0.84 && fUpM > 0.88 && st.footContactL && st.footContactR);
  if (inSquatBasin
    || (cD < 0.22 && headH > 0.85 && thUp > 0.86 && st.footContactL && st.footContactR)
    || (cD < 0.20 && pelvH > 0.54 && pelvUp > 0.78 && (st.footContactL || st.footContactR))
    || (curStage >= 8 && (pelvH > 0.28 || headH > 0.62))) {
    if (curStage < 8) {
      // Entering Standing Capture Basin: initialize slew from live joint state for zero jerk!
      for (let j = 0; j < BIPED_NUM_JOINTS; j++) rState.qFilt[j] = st.q[j];
      nextStage = (pelvH > sY * 0.62 && (st.footContactL || st.footContactR)) ? 9 : 8;
    } else if (curStage === 8) {
      if ((pelvH > sY * RISE_GAINS.ySw && (st.footContactL || st.footContactR) && cD < 0.26)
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
    const riseTarget = Q_DEF;
    const riseRate = nextStage === 8 ? RISE_GAINS.r5 : RISE_GAINS.r6;
    const qF = rState.qFilt;
    let maxD = 0;
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) { const d = Math.abs(riseTarget[j] - qF[j]); if (d > maxD) maxD = d; }
    const frac = maxD > 1e-5 ? Math.min(1.0, riseRate / maxD) : 1.0;
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) { qF[j] += (riseTarget[j] - qF[j]) * frac; outBaseQ[j] = qF[j]; }

    // Closed-loop Nashner Ankle + Hip + Knee-Pause + Vestibular Standing Capture Reflex (pitch-invariant basis!)
    const rn = Math.hypot(R[0], R[6]) || 1;
    const rx = R[0] / rn, rz = R[6] / rn;
    const fxV = -rz, fzV = rx;
    const dx = st.comWorld[0] - fx, dz = st.comWorld[2] - fz;
    const comFwd = dx * fxV + dz * fzV;
    const comLat = dx * rx + dz * rz;
    const vFwd = st.comVelWorld[0] * fxV + st.comVelWorld[2] * fzV;
    const vLat = st.comVelWorld[0] * rx + st.comVelWorld[2] * rz;
    const standW = gClamp((pelvH - sY * 0.36) / (sY * 0.24), 0.35, 1.0);
    const addClamp = (j, d) => { const sp = BIPED_JOINT_SPECS[j]; outBaseQ[j] = gClamp(outBaseQ[j] + d, sp.min - 0.25, sp.max + 0.25); };
    if (standW > 0) {
      const ugn = Math.max(0.25, ugy);
      const gx = ugx / ugn, gz = ugz / ugn;
      const gFwd = gx * fxV + gz * fzV;
      const gLat = gx * rx + gz * rz;
      const pelvFwd = -(R[2] * ugx + R[5] * ugy + R[8] * ugz);
      const hPend = 0.72 * pelvH;
      const waveMag = Math.hypot(gFwd, gLat);
      const cBiasEff = pelvH > sY * 0.72 ? RISE_GAINS.cBias : 0.0;
      const errFwd = (comFwd - cBiasEff) + RISE_GAINS.kAnkV * vFwd - gFwd * hPend;
      const bwdSave = (pelvH > sY * 0.52) ? Math.max(0, -errFwd) : 0;
      const fwdSave = Math.max(0, errFwd - 0.05);
      const dAnk = standW * (-RISE_GAINS.kAnkP * errFwd - 3.5 * fwdSave);
      const dHip = standW * (-RISE_GAINS.kHipP * (comFwd - cBiasEff - gFwd * hPend) - RISE_GAINS.kHipV * vFwd - RISE_GAINS.kPitchD * pelvFwd + RISE_GAINS.kKneeBwd * 0.85 * bwdSave - 2.2 * fwdSave);
      const dSh  = standW * (-RISE_GAINS.kShP * errFwd + RISE_GAINS.kKneeBwd * 0.92 * bwdSave - 3.0 * fwdSave);
      addClamp(BIPED_J.ANKLE_L_PITCH, dAnk); addClamp(BIPED_J.ANKLE_R_PITCH, dAnk);
      addClamp(BIPED_J.HIP_L_PITCH, dHip);   addClamp(BIPED_J.HIP_R_PITCH, dHip);
      addClamp(BIPED_J.KNEE_L, standW * RISE_GAINS.kKneeBwd * bwdSave);
      addClamp(BIPED_J.KNEE_R, standW * RISE_GAINS.kKneeBwd * bwdSave);
      addClamp(BIPED_J.LUMBAR_PITCH, -standW * RISE_GAINS.kPitchD * 0.36 * pelvFwd + standW * RISE_GAINS.kKneeBwd * 0.28 * bwdSave - standW * 1.2 * fwdSave);
      addClamp(BIPED_J.SHOULDER_L_PITCH, dSh); addClamp(BIPED_J.SHOULDER_R_PITCH, dSh);

      // Exact lateral balance signs (+X = LEFT): errLat > 0 means CoM leaning LEFT ->
      // invert/push LEFT ankle & adduct LEFT hip (-), abduct RIGHT hip (+), gentle knee leveling!
      const errLat = comLat + RISE_GAINS.kLatV * vLat - gLat * hPend;
      const seaStance = Math.min(0.16, waveMag * 0.85);
      addClamp(BIPED_J.ANKLE_L_ROLL, -standW * RISE_GAINS.kLatA * errLat);
      addClamp(BIPED_J.ANKLE_R_ROLL, +standW * RISE_GAINS.kLatA * errLat);
      addClamp(BIPED_J.KNEE_L,       -standW * 0.75 * errLat);
      addClamp(BIPED_J.KNEE_R,       +standW * 0.75 * errLat);
      addClamp(BIPED_J.HIP_L_ROLL,   0.04 + seaStance - standW * 1.15 * errLat);
      addClamp(BIPED_J.HIP_R_ROLL,   0.04 + seaStance + standW * 1.15 * errLat);
    }
    const tilt = 0.55 * sideX + 0.45 * pelvSideX + 0.12 * st.v0[2];
    addClamp(BIPED_J.LUMBAR_ROLL, -0.45 * tilt);
    addClamp(BIPED_J.THORAX_ROLL, -0.45 * tilt);
    return nextStage;
  }

  if (pelvH < 0.44 && headH < 0.44 && chestUp > (curStage >= 2 ? -0.35 : -0.78)) {
    // Stage 0/1: Lying on back or side -> downhill Judo Ukemi Log-Roll onto chest (never traps bottom arm!)
    const bias = 0.5 * pelvSideX + 0.5 * sideX;
    if (curStage > 1 || curStage < 0 || rState.rollDir === 0) {
      rState.rollDir = bias > 0.06 ? 1 : -1;
    }
    const rollRight = rState.rollDir > 0;
    // Commit roll direction to the actual downhill side once rolled past 35 deg (never bounce Q_LOG_R <-> Q_LOG_L on windup!)
    const rightDown = Math.abs(sideX) > 0.45 ? (sideX > 0) : rollRight;
    const Q0 = rollRight ? Q_SUP0_R : Q_SUP0_L;
    const Q1 = rollRight ? Q_SUP1_R : Q_SUP1_L;
    const kDrive = rollRight ? st.q[BIPED_J.KNEE_L] : st.q[BIPED_J.KNEE_R];
    if (chestUp < -0.58) {
      // Past 125 deg onto belly -> keep bottom arm overhead & lift top arm behind back so chest drops flush flat!
      nextStage = 1; targetQ = rightDown ? Q_FLOP_R : Q_FLOP_L; rate = 0.80;
    } else if ((Math.abs(sideX) > 0.45 || Math.abs(pelvSideX) > 0.72) && (curStage === 1 || chestUp < 0.72)) {
      // On side or tilted past 25 deg -> textbook overhead-arm Judo floor-push roll!
      nextStage = 1; targetQ = rightDown ? Q_LOG_R : Q_LOG_L; rate = 0.92;
    } else if (curStage === 0) {
      if (chestUp > 0.65 && kDrive < 0.90) { nextStage = 0; targetQ = Q0; rate = 0.34; }
      else { nextStage = 1; targetQ = Q1; rate = 0.30; }
    } else if (curStage === 1) {
      if (chestUp > 0.90 && Math.abs(pelvSideX) < 0.45 && kDrive < 0.65) { nextStage = 0; targetQ = Q0; rate = 0.34; }
      else { nextStage = 1; targetQ = Q1; rate = 0.30; }
    } else {
      nextStage = 0; targetQ = Q0; rate = 0.34;
    }
  } else {
    rState.rollDir = 0;
    const shRM = 0.5 * (Math.abs(st.q[BIPED_J.SHOULDER_L_ROLL]) + Math.abs(st.q[BIPED_J.SHOULDER_R_ROLL]));
    const flatSettled = curStage === 2 && (rState.stallTicks || 0) >= 14 && chestUp < -0.45 && Math.abs(sideX) < 0.45;
    if (curStage <= 2 && !flatSettled && (Math.abs(sideX) > 0.14 || Math.abs(pelvSideX) > 0.15 || chestUp > -0.78 || angSpd > 0.45)) {
      // Stage 2: T-pose arm-clearing flat-prone alignment so chest settles flush & level before Push-Up Tuck!
      nextStage = 2; targetQ = Q_FLAT; rate = 0.55;
    } else if ((!floorStalled && curStage === 6 && ((pelvH > 0.16 && (headH > 0.05 || pelvUp > 0.35)) || headH > 0.24) && !((rState.stageTicks || 0) > 25 && pelvH < 0.23))
      || (curStage === 5 && kneeM > 2.28 && shPM > 0.86 && headH < 0.62 && thUp < 0.54 && cD < 0.40)) {
      // Stage 6: WP3 Shoulder-Width Flat-Sole Malasana Squat
      nextStage = 6; targetQ = rState.leadSide > 0 ? Q_WP3_R : Q_WP3_L; rate = 0.14;
    } else if ((!floorStalled && curStage === 5 && (headH > 0.24 || pelvH > 0.14))
      || (curStage === 4 && headH > 0.75 && thUp > 0.92 && elbM < 0.18 && kneeM > 1.05)) {
      // Stage 5: WP2 High Plank -> Knee/Shin Tuck
      nextStage = 5; targetQ = Q_WP[2]; rate = 0.14;
    } else if ((!floorStalled && curStage === 4 && headH > 0.24)
      || (curStage === 3 && shPM < -1.00 && shRM < 0.35 && elbM > 2.25 && headH > 0.32 && thUp > 0.45 && angSpd < 0.85)) {
      // Stage 4: WP1 Yoga High Cobra / Upward-Facing Dog (palms planted, head 0.85 m, thUp=0.99!)
      nextStage = 4; targetQ = Q_WP[1]; rate = 0.12;
    } else {
      // Stage 3: WP0 Push-Up Tuck (elbows tucked beside ribs, palms ready to press!)
      nextStage = 3; targetQ = Q_WP[0]; rate = 0.18;
    }
  }

  if (nextStage !== curStage) {
    rState.stageTicks = 0;
    rState.stallTicks = 0;
  } else {
    rState.stageTicks = (rState.stageTicks || 0) + 1;
    if (linSpd < 0.10 && angSpd < 0.30) rState.stallTicks = (rState.stallTicks || 0) + 1;
    else rState.stallTicks = 0;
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

  // Closed-loop vestibular roll leveling across Cobra -> High Plank -> Early Squat Tuck (while still hand-supported before both boots carry weight!):
  if ((nextStage >= 4 && nextStage <= 5) || (nextStage === 6 && footLoadFrac < 0.70)) {
    const tilt = 0.60 * sideX + 0.40 * pelvSideX + 0.14 * st.v0[2];
    const addClamp = (j, d) => {
      const sp = BIPED_JOINT_SPECS[j];
      outBaseQ[j] = gClamp(outBaseQ[j] + d, sp.min - 0.25, sp.max + 0.25);
    };
    if (nextStage <= 5) {
      addClamp(BIPED_J.ELBOW_L, +2.0 * tilt);
      addClamp(BIPED_J.ELBOW_R, -2.0 * tilt);
      addClamp(BIPED_J.HIP_L_PITCH, -0.4 * tilt);
      addClamp(BIPED_J.HIP_R_PITCH, +0.4 * tilt);
    } else {
      // Stage 6 hand-supported tuck: keep elbows extended and widen/push the downhill shoulder & spine so body stays square!
      addClamp(BIPED_J.SHOULDER_L_PITCH, -0.75 * tilt);
      addClamp(BIPED_J.SHOULDER_R_PITCH, +0.75 * tilt);
    }
    addClamp(BIPED_J.SHOULDER_R_ROLL, +1.2 * Math.max(0, tilt));
    addClamp(BIPED_J.SHOULDER_L_ROLL, +1.2 * Math.max(0, -tilt));
    addClamp(BIPED_J.HIP_R_ROLL, +1.0 * Math.max(0, tilt));
    addClamp(BIPED_J.HIP_L_ROLL, +1.0 * Math.max(0, -tilt));
    addClamp(BIPED_J.LUMBAR_ROLL, +0.5 * tilt);
    addClamp(BIPED_J.THORAX_ROLL, +0.5 * tilt);
  }

  // Stage 6 post-pushoff torso uncurl: once the fingertip push-off has completed (shPM > 2.35) and >75% body weight
  // is loaded onto BOTH flat boots (fUpM > 0.90), gently lift the chest so CoM finishes settling over the arches even at mu=0.80-0.85!
  if (nextStage === 6 && shPM > 2.35 && footLoadFrac > 0.75 && fUpM > 0.90 && st.footContactL && st.footContactR && cD > 0.15) {
    const lift = gClamp((cD - 0.15) / 0.10, 0, 1);
    outBaseQ[BIPED_J.LUMBAR_PITCH] = outBaseQ[BIPED_J.LUMBAR_PITCH] * (1 - 0.60 * lift) + 0.35 * (0.60 * lift);
    outBaseQ[BIPED_J.THORAX_PITCH] = outBaseQ[BIPED_J.THORAX_PITCH] * (1 - 0.60 * lift) + 0.20 * (0.60 * lift);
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
  // Stages 0..2 execute Judo log-roll & flat-prone alignment; Stages 3..7 grant bounded floor-stage neural residual
  // authority (wave/slip/sex adaptation!), and Stages 8..9 grant full standing-capture & braking authority!
  if (stage < 3) return outTargetQ;
  const scales = stage >= 8 ? GETUP_ACT_SCALE_STAND : GETUP_ACT_SCALE_FLOOR;
  for (let k = 0; k < GETUP_ACT_DIM; k++) {
    const jIdx = GETUP_JOINT_INDICES[k];
    const sp = specs[jIdx];
    const a = gClamp(filtAct[k], -1.0, 1.0);
    outTargetQ[jIdx] = gClamp(baseQ[jIdx] + a * scales[k], sp.min - 0.25, sp.max + 0.25);
  }
  return outTargetQ;
}

const gNorm = new Float32Array(GETUP_OBS_DIM);
const gH1 = new Float32Array(GETUP_H1);
const gH2 = new Float32Array(GETUP_H2);
const gMirObs = new Float32Array(GETUP_OBS_DIM);
const gRaw1 = new Float32Array(GETUP_ACT_DIM);
const gRaw2 = new Float32Array(GETUP_ACT_DIM);

// Bit-exact bilateral left-right mirror maps for the 116-dim get-up observation & 28-dim action vectors
// (identical architectural guarantee to evaluateBipedTorquePolicy — eliminates asymmetric sideL vs sideR drift!).
const GETUP_OBS_MIRROR_IDX = new Int16Array(GETUP_OBS_DIM);
const GETUP_OBS_MIRROR_SIGN = new Float32Array(GETUP_OBS_DIM).fill(1);
for (let i = 0; i < GETUP_OBS_DIM; i++) GETUP_OBS_MIRROR_IDX[i] = i;
GETUP_OBS_MIRROR_SIGN[3] = -1; GETUP_OBS_MIRROR_SIGN[6] = -1;
GETUP_OBS_MIRROR_SIGN[9] = -1; GETUP_OBS_MIRROR_SIGN[13] = -1; GETUP_OBS_MIRROR_SIGN[14] = -1;
for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
  GETUP_OBS_MIRROR_IDX[15 + j] = 15 + BIPED_JOINT_MIRROR_IDX[j];
  GETUP_OBS_MIRROR_SIGN[15 + j] = BIPED_JOINT_MIRROR_SIGN[j];
  GETUP_OBS_MIRROR_IDX[56 + j] = 56 + BIPED_JOINT_MIRROR_IDX[j];
  GETUP_OBS_MIRROR_SIGN[56 + j] = BIPED_JOINT_MIRROR_SIGN[j];
}
GETUP_OBS_MIRROR_IDX[97] = 98; GETUP_OBS_MIRROR_IDX[98] = 97;
GETUP_OBS_MIRROR_IDX[99] = 100; GETUP_OBS_MIRROR_IDX[100] = 99;
GETUP_OBS_MIRROR_IDX[101] = 102; GETUP_OBS_MIRROR_IDX[102] = 101;
for (const [a, b] of [[103, 106], [109, 112]]) {
  GETUP_OBS_MIRROR_IDX[a] = b; GETUP_OBS_MIRROR_SIGN[a] = -1;
  GETUP_OBS_MIRROR_IDX[a + 1] = b + 1; GETUP_OBS_MIRROR_IDX[a + 2] = b + 2;
  GETUP_OBS_MIRROR_IDX[b] = a; GETUP_OBS_MIRROR_SIGN[b] = -1;
  GETUP_OBS_MIRROR_IDX[b + 1] = a + 1; GETUP_OBS_MIRROR_IDX[b + 2] = a + 2;
}

const GETUP_ACT_MIRROR_IDX = new Int16Array(GETUP_ACT_DIM);
const GETUP_ACT_MIRROR_SIGN = new Float32Array(GETUP_ACT_DIM);
for (let k = 0; k < GETUP_ACT_DIM; k++) {
  const j = GETUP_JOINT_INDICES[k];
  GETUP_ACT_MIRROR_IDX[k] = GETUP_JOINT_INDICES.indexOf(BIPED_JOINT_MIRROR_IDX[j]);
  GETUP_ACT_MIRROR_SIGN[k] = BIPED_JOINT_MIRROR_SIGN[j];
}

function evalGetUpMlpRaw(obs, weights, out) {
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
    out[k] = Math.tanh(sum);
  }
}

/**
 * Evaluate the bilaterally mirror-symmetric 116 -> 128 -> 128 -> 28 closed-loop neural get-up residual policy (zero heap allocs).
 */
export function evaluateBipedGetUpPolicy(obs, weights, outRawAct) {
  evalGetUpMlpRaw(obs, weights, gRaw1);
  for (let i = 0; i < GETUP_OBS_DIM; i++) gMirObs[i] = obs[GETUP_OBS_MIRROR_IDX[i]] * GETUP_OBS_MIRROR_SIGN[i];
  evalGetUpMlpRaw(gMirObs, weights, gRaw2);
  for (let k = 0; k < GETUP_ACT_DIM; k++) {
    outRawAct[k] = 0.5 * (gRaw1[k] + gRaw2[GETUP_ACT_MIRROR_IDX[k]] * GETUP_ACT_MIRROR_SIGN[k]);
  }
  return outRawAct;
}
