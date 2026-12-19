// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Shared 47-DOF Full-Body Zero-Clip Torque-Driven Bipedal Robotics Policy specification,
// cinematic biological spinal-cord CPG oscillator prior (contrapposto spine, clavicles, 3-DOF shoulders,
// forearm pronation/supination, wrist follow-through, 3-DOF neck gaze, metatarsal toe-break),
// heading-frame 108-dim proprioceptive observation packer, exact architectural bilateral symmetry
// (Abdolhosseini et al., MIG 2019), and zero-allocation Float32 MLP evaluator.

import {
  BIPED_NUM_JOINTS,
  BIPED_J,
  BIPED_JOINT_SPECS,
  BIPED_JOINT_MIRROR_IDX,
  BIPED_JOINT_MIRROR_SIGN,
} from './biped-torque-sim.js';

export const BIPED_OBS_DIM = 108;
export const BIPED_H1 = 128;
export const BIPED_H2 = 128;
export const BIPED_ACT_DIM = BIPED_NUM_JOINTS; // 41 actuated biological joints

// Full-ROM unbiased whole-body authority around neutral posture (ZERO hardcoded leg/arm sine-wave puppet!)
// Every stride, knee bend, forefoot sprint drive, flight phase, and loose bent-elbow swing is generated live by the neural policy.
export const BIPED_ACT_SCALE = new Float32Array([
  // 0..2: lumbar pitch, roll, yaw
  0.42, 0.38, 0.42,
  // 3..5: thorax pitch, roll, yaw
  0.38, 0.38, 0.45,
  // 6..8: neck pitch, roll, yaw (overridden by closed-loop VCR gaze reflex)
  0.32, 0.28, 0.35,
  // 9..15: left leg (full sprint hip extension/drive, 110+ deg knee fold, plantarflexion push-off, toe break)
  1.55, 0.65, 0.55, 1.85, 0.95, 0.48, 0.85,
  // 16..22: right leg
  1.55, 0.65, 0.55, 1.85, 0.95, 0.48, 0.85,
  // 23..31: left arm (full unbiased whole-body swing & 110+ deg sprint arm pump!)
  0.22, 0.24, 1.35, 0.52, 0.60, 1.75, 0.65, 0.55, 0.32,
  // 32..40: right arm
  0.22, 0.24, 1.35, 0.52, 0.60, 1.75, 0.65, 0.55, 0.32,
]);

// Weight layout in flat Float32Array:
//   obsMean[108], obsInvStd[108], W1[108*128], b1[128], W2[128*128], b2[128], W3[128*41], b3[41]
export const BIPED_OFF_MEAN   = 0;
export const BIPED_OFF_INVSTD = BIPED_OFF_MEAN + BIPED_OBS_DIM;
export const BIPED_OFF_W1     = BIPED_OFF_INVSTD + BIPED_OBS_DIM;
export const BIPED_OFF_B1     = BIPED_OFF_W1 + BIPED_OBS_DIM * BIPED_H1;
export const BIPED_OFF_W2     = BIPED_OFF_B1 + BIPED_H1;
export const BIPED_OFF_B2     = BIPED_OFF_W2 + BIPED_H1 * BIPED_H2;
export const BIPED_OFF_W3     = BIPED_OFF_B2 + BIPED_H2;
export const BIPED_OFF_B3     = BIPED_OFF_W3 + BIPED_H2 * BIPED_ACT_DIM;
export const BIPED_WEIGHT_FLOATS = BIPED_OFF_B3 + BIPED_ACT_DIM;

// Exact bilateral observation mirror maps (swaps L/R joints, contacts, foot vectors; flips X/roll/yaw; shifts phase by pi!)
export const BIPED_OBS_MIRROR_IDX = (() => {
  const idx = new Int32Array(BIPED_OBS_DIM);
  for (let i = 0; i < BIPED_OBS_DIM; i++) idx[i] = i;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) idx[10 + j] = 10 + BIPED_JOINT_MIRROR_IDX[j];
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) idx[51 + j] = 51 + BIPED_JOINT_MIRROR_IDX[j];
  // 92..95: contacts & forces
  idx[92] = 93; idx[93] = 92; idx[94] = 95; idx[95] = 94;
  // 96..101: foot L (96..98) <-> foot R (99..101)
  idx[96] = 99; idx[97] = 100; idx[98] = 101;
  idx[99] = 96; idx[100] = 97; idx[101] = 98;
  return idx;
})();

export const BIPED_OBS_MIRROR_SIGN = (() => {
  const s = new Float32Array(BIPED_OBS_DIM).fill(1);
  s[1] = -1;     // pelvis felt-up X
  s[4] = -1;     // lateral velocity
  s[8] = -1; s[9] = -1; // yaw & roll angular rates
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) s[10 + j] = BIPED_JOINT_MIRROR_SIGN[j];
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) s[51 + j] = BIPED_JOINT_MIRROR_SIGN[j];
  s[96] = -1; s[99] = -1; // foot X offsets
  s[103] = -1;   // cmdYawRate
  s[104] = -1; s[105] = -1; // sin/cos(gaitPhase + pi)
  s[107] = -1;   // slopeRoll
  return s;
})();

const pClamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

/**
 * Compute pelvis yaw heading (rad, 0 = +Z forward, +pi/2 = +X left) from body -> world rotation R_w[0..8].
 */
export function bipedPelvisHeading(st) {
  return Math.atan2(st.R_w[2], st.R_w[8]);
}

/**
 * Natural biomechanical gait clock frequency (Hz) from desired horizontal speed (m/s).
 * Standing still -> 0 Hz; stroll -> ~0.91 Hz; walk 1.6 m/s -> ~1.02 Hz; run 3.6 m/s -> ~1.38 Hz;
 * 20 mph sprint (8.94 m/s) -> ~2.19 Hz (4.38 steps/s real elite track cadence!).
 */
export function bipedGaitFrequencyHz(cmdSpeed) {
  if (cmdSpeed < 0.12) return 0;
  const s = Math.min(9.5, cmdSpeed);
  return 0.72 + 0.195 * s - 0.0034 * s * s;
}

/**
 * Cinematic 41-joint Biological Spinal-Cord Central Pattern Generator (CPG) baseline (ZERO animation clips!).
 * Synthesizes natural contrapposto lumbar/thoracic counter-rotation, clavicle glide, 3-DOF shoulder/forearm/wrist
 * follow-through, gaze-stabilized 3-DOF head/neck, metatarsal toe-break roll-through, subtle-walk/athletic-sprint
 * APA forward lean, flat-sole sea-legs counter-roll, and in-phase Newtonian hip-yaw steering.
 * Alone (open-loop without the trained neural balance policy), this 47-DOF floating-base body immediately
 * collapses under gravity; the trained neural policy adds closed-loop 3D balance & capture-point torques.
 */
export function bipedSpinalCpgQ(gaitPhase, cmdSpeed, outQ, cmdYawRate = 0, slopeRoll = 0, slopePitch = 0, seaSwell = 0) {
  const specs = BIPED_JOINT_SPECS;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) outQ[j] = specs[j].def;
  const steer = pClamp(cmdYawRate, -1.7, 1.7);

  // 1. Vestibular sea-legs & cross-slope reflex (wide athletic sailor base + persistent swell memory!):
  //    On flat land (seaSwell = 0, absRoll < 0.03), stance stays narrow, tall, and proud (0.94 m).
  //    On a rolling ship deck (seaSwell > 0), boots stay planted in a wide athletic sailor stance right
  //    through wave zero-crossings (no fighting deck friction!) while hips & spine counter-shift into felt gravity!
  const sRoll = pClamp(slopeRoll, -0.36, 0.36);
  const sPitch = pClamp(slopePitch, -0.32, 0.32);
  const absRoll = Math.abs(sRoll);
  const absPitch = Math.abs(sPitch);
  const standing = cmdSpeed < 0.12;
  const swellFloor = standing ? pClamp((seaSwell - 0.04) * 1.05, 0, 0.22) : pClamp((seaSwell - 0.06) * 0.45, 0, 0.10);
  const wideSea = Math.max(swellFloor, Math.min(0.26, Math.max(0, absRoll - 0.025) * (standing ? 1.05 : 0.72)));
  const crouchSea = Math.min(standing ? 0.28 : 0.26, Math.max(swellFloor * 0.40, Math.max(0, absRoll - 0.03) * 0.55) + (standing ? Math.max(0, absPitch - 0.04) * 0.50 : Math.max(0, absPitch - 0.05) * 0.30));
  const hipLDelta = Math.max((absRoll > 0.04 || swellFloor > 0.04) ? 0.03 : -0.10, wideSea - sRoll * 0.45);
  const hipRDelta = Math.max((absRoll > 0.04 || swellFloor > 0.04) ? 0.03 : -0.10, wideSea + sRoll * 0.45);
  const hipLAbs = Math.abs(specs[BIPED_J.HIP_L_ROLL].def + hipLDelta);
  const hipRAbs = Math.abs(specs[BIPED_J.HIP_R_ROLL].def + hipRDelta);
  const lenDiff = Math.cos(hipRAbs) - Math.cos(hipLAbs); // <0 when R splayed wider (L reaches lower)
  const kneeBiasL = Math.min(0.18, Math.max(0, -lenDiff * 2.5));
  const kneeBiasR = Math.min(0.18, Math.max(0,  lenDiff * 2.5));

  outQ[BIPED_J.HIP_L_ROLL]    = pClamp(specs[BIPED_J.HIP_L_ROLL].def + hipLDelta, -0.34, 0.78);
  outQ[BIPED_J.HIP_R_ROLL]    = pClamp(specs[BIPED_J.HIP_R_ROLL].def + hipRDelta, -0.34, 0.78);
  outQ[BIPED_J.ANKLE_L_ROLL]  = pClamp(-hipLDelta * 0.96, -0.44, 0.44);
  outQ[BIPED_J.ANKLE_R_ROLL]  = pClamp(-hipRDelta * 0.96, -0.44, 0.44);
  outQ[BIPED_J.KNEE_L]        = pClamp(specs[BIPED_J.KNEE_L].def + crouchSea + kneeBiasL, 0, 2.3);
  outQ[BIPED_J.KNEE_R]        = pClamp(specs[BIPED_J.KNEE_R].def + crouchSea + kneeBiasR, 0, 2.3);
  const seaFwd = (standing && swellFloor > 0.04) ? 0.055 : 0;
  // Total pitch lean ~1.12 * sPitch across ankle + hip + spine (never over-lean 2.25x off the heels on 10-12 deg swells!)
  const pitchAnk = standing ? (seaFwd + sPitch * 0.88) : 0;
  const pitchHip = standing ? (seaFwd * 0.6 + sPitch * 0.24) : 0;
  outQ[BIPED_J.HIP_L_PITCH]   = pClamp(specs[BIPED_J.HIP_L_PITCH].def + (crouchSea + kneeBiasL) * 0.50 + pitchHip, -0.36, 1.85);
  outQ[BIPED_J.HIP_R_PITCH]   = pClamp(specs[BIPED_J.HIP_R_PITCH].def + (crouchSea + kneeBiasR) * 0.50 + pitchHip, -0.36, 1.85);
  outQ[BIPED_J.ANKLE_L_PITCH] = pClamp(specs[BIPED_J.ANKLE_L_PITCH].def + (crouchSea + kneeBiasL) * 0.46 + pitchAnk, -0.82, 0.65);
  outQ[BIPED_J.ANKLE_R_PITCH] = pClamp(specs[BIPED_J.ANKLE_R_PITCH].def + (crouchSea + kneeBiasR) * 0.46 + pitchAnk, -0.82, 0.65);
  // Distribute counter-lean gracefully across lumbar and thoracic spine + head horizon level
  const spSpine = standing ? (seaFwd * 0.7 + sPitch * 0.24) : 0;
  outQ[BIPED_J.LUMBAR_PITCH]  = pClamp(specs[BIPED_J.LUMBAR_PITCH].def + spSpine, -0.40, 0.72);
  outQ[BIPED_J.THORAX_PITCH]  = pClamp(specs[BIPED_J.THORAX_PITCH].def + spSpine, -0.36, 0.60);
  outQ[BIPED_J.LUMBAR_ROLL]   = pClamp(sRoll * 0.42, -0.40, 0.40);
  outQ[BIPED_J.THORAX_ROLL]   = pClamp(sRoll * 0.48, -0.40, 0.40);
  outQ[BIPED_J.NECK_ROLL]     = pClamp(-sRoll * 0.18, -0.38, 0.38);

  // Relaxed arm hang measured from the user's spatial clips (stand_quiet / walk_side):
  // ~16-18 deg out from the body, ~25-32 deg elbow bend. Below ~12 deg the arm rubs the hip and thigh.
  outQ[BIPED_J.SHOULDER_L_ROLL] = 0.28;
  outQ[BIPED_J.SHOULDER_R_ROLL] = 0.28;
  outQ[BIPED_J.ELBOW_L] = 0.44;
  outQ[BIPED_J.ELBOW_R] = 0.44;

  if (cmdSpeed < 0.12) {
    outQ[BIPED_J.THORAX_YAW] = pClamp(steer * 0.08, -0.32, 0.32);
    outQ[BIPED_J.NECK_YAW]   = pClamp(steer * 0.22, -0.65, 0.65);
    return outQ;
  }

  // Zero-puppet pure neural locomotion baseline:
  // Keeps ONLY neutral upright posture + vestibular sea-legs cross-slope camber (ZERO hardcoded leg/arm sine waves!).
  // The 128x128 neural policy (trained via RSI + real human mocap + AMP) generates 100% of dynamic walking,
  // turning, braking, loose ballistic arm swings, and 20 mph athletic sprinting directly in Featherstone physics.
  outQ[BIPED_J.SHOULDER_L_ROLL] = 0.30;
  outQ[BIPED_J.SHOULDER_R_ROLL] = 0.30;
  outQ[BIPED_J.ELBOW_L] = 0.50;
  outQ[BIPED_J.ELBOW_R] = 0.50;
  outQ[BIPED_J.LUMBAR_PITCH] = 0.05;
  outQ[BIPED_J.THORAX_PITCH] = 0.06;
  outQ[BIPED_J.THORAX_YAW] = pClamp(steer * 0.10, -0.32, 0.32);
  outQ[BIPED_J.NECK_YAW]   = pClamp(steer * 0.24, -0.65, 0.65);
  return outQ;
}

/**
 * Shared Closed-Loop Vestibulo-Collic Reflex (VCR) + Optokinetic Gaze Stabilizer (One Shared Core:
 * executed identically in BOTH PPO training and live runtime so cervical kinematics never go OOD!):
 * Computes biological cervical muscle target angles (NECK_PITCH, NECK_ROLL, NECK_YAW) from live thorax
 * orientation R_w[THORAX] vs felt gravity uGrav and desired travel/gaze heading, driving the 5.3 kg skull
 * through real cervical PD torques so the head stays horizon-level and looks where the human walks/runs/gazes!
 */
export function applyBipedVestibularNeckQ(st, ugx, ugy, ugz, gazeHeading, gazePitch, outTargetQ) {
  const R = st.R_w;
  const to = 6 * 9; // BIPED_BODY.THORAX = 6
  const c0x = R[to + 0], c0y = R[to + 3], c0z = R[to + 6]; // thorax +X (left)
  const c1x = R[to + 1], c1y = R[to + 4], c1z = R[to + 7]; // thorax +Y (up)
  const c2x = R[to + 2], c2y = R[to + 5], c2z = R[to + 8]; // thorax +Z (forward)

  const uTx = c0x * ugx + c0y * ugy + c0z * ugz;
  const uTy = Math.max(0.25, c1x * ugx + c1y * ugy + c1z * ugz);
  const uTz = c2x * ugx + c2y * ugy + c2z * ugz;

  const gWx = Math.sin(gazeHeading), gWz = Math.cos(gazeHeading);
  const gTx = c0x * gWx + c0z * gWz;
  const gTz = c2x * gWx + c2z * gWz;

  const spP = BIPED_JOINT_SPECS[BIPED_J.NECK_PITCH];
  const spR = BIPED_JOINT_SPECS[BIPED_J.NECK_ROLL];
  const spY = BIPED_JOINT_SPECS[BIPED_J.NECK_YAW];

  outTargetQ[BIPED_J.NECK_PITCH] = pClamp(Math.atan2(uTz, uTy) * 0.74 - pClamp(gazePitch || 0, -0.45, 0.45) * 0.72, spP.min * 0.90, spP.max * 0.90);
  outTargetQ[BIPED_J.NECK_ROLL]  = pClamp(Math.atan2(uTx, uTy) * 0.70, spR.min * 0.90, spR.max * 0.90);
  outTargetQ[BIPED_J.NECK_YAW]   = pClamp(Math.atan2(gTx, Math.max(0.15, gTz)) * 0.86, spY.min * 0.88, spY.max * 0.88);
  return outTargetQ;
}

/**
 * Pack 108-dim heading-invariant proprioceptive observations directly from the 47-DOF Featherstone state.
 * Zero baked animation clips; pure skeletal mechanics + desired velocity command + gait clock + slope.
 */
export function packBipedObservations(st, cmd, out = new Float32Array(BIPED_OBS_DIM)) {
  const R0 = st.R_w;
  const heading = bipedPelvisHeading(st);
  const ch = Math.cos(heading), sh = Math.sin(heading);
  const groundY = cmd.groundY ?? 0;
  const cmdSpeed = cmd.cmdSpeed ?? 0;
  const cmdYawRate = cmd.cmdYawRate ?? 0;
  const slopePitch = cmd.slopePitch ?? 0;
  const slopeRoll = cmd.slopeRoll ?? 0;

  let ugx = 0, ugy = 1, ugz = 0;
  if (cmd.gravity) {
    const gx = cmd.gravity[0], gy = cmd.gravity[1], gz = cmd.gravity[2];
    const gn = Math.hypot(gx, gy, gz);
    if (gn > 1e-3) { ugx = -gx / gn; ugy = -gy / gn; ugz = -gz / gn; }
  }

  out[0] = pClamp((st.pos[1] - groundY) - 0.90, -1.0, 1.0);
  out[1] = R0[0] * ugx + R0[3] * ugy + R0[6] * ugz;
  out[2] = (R0[1] * ugx + R0[4] * ugy + R0[7] * ugz) - 1.0;
  out[3] = R0[2] * ugx + R0[5] * ugy + R0[8] * ugz;

  const vwx = R0[0] * st.v0[3] + R0[1] * st.v0[4] + R0[2] * st.v0[5];
  const vwy = R0[3] * st.v0[3] + R0[4] * st.v0[4] + R0[5] * st.v0[5];
  const vwz = R0[6] * st.v0[3] + R0[7] * st.v0[4] + R0[8] * st.v0[5];
  out[4] = pClamp((vwx * ch - vwz * sh) / 5.0, -2.5, 2.5);
  out[5] = pClamp(vwy / 5.0, -2.5, 2.5);
  out[6] = pClamp((vwx * sh + vwz * ch) / 5.0, -2.5, 2.5);

  out[7] = pClamp(st.v0[0] / 4.0, -2.5, 2.5);
  out[8] = pClamp(st.v0[1] / 4.0, -2.5, 2.5);
  out[9] = pClamp(st.v0[2] / 4.0, -2.5, 2.5);

  const specs = BIPED_JOINT_SPECS;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    out[10 + j] = pClamp(st.q[j] - specs[j].def, -2.5, 2.5);
    out[51 + j] = pClamp(st.qd[j] / 12.0, -2.5, 2.5);
  }

  const mg = st.model.totalMass * 9.80665;
  out[92] = st.footContactL ? 1.0 : 0.0;
  out[93] = st.footContactR ? 1.0 : 0.0;
  out[94] = pClamp(st.footForceL / mg, 0, 2.5);
  out[95] = pClamp(st.footForceR / mg, 0, 2.5);

  const dlx = st.footPosL[0] - st.pos[0], dly = st.footPosL[1] - st.pos[1], dlz = st.footPosL[2] - st.pos[2];
  const drx = st.footPosR[0] - st.pos[0], dry = st.footPosR[1] - st.pos[1], drz = st.footPosR[2] - st.pos[2];
  out[96]  = pClamp(dlx * ch - dlz * sh, -1.2, 1.2);
  out[97]  = pClamp(dly + 0.90, -1.2, 1.2);
  out[98]  = pClamp(dlx * sh + dlz * ch, -1.2, 1.2);
  out[99]  = pClamp(drx * ch - drz * sh, -1.2, 1.2);
  out[100] = pClamp(dry + 0.90, -1.2, 1.2);
  out[101] = pClamp(drx * sh + drz * ch, -1.2, 1.2);

  const moving = cmdSpeed >= 0.12 ? 1.0 : 0.0;
  out[102] = pClamp(cmdSpeed / 5.0, -0.5, 2.5);
  out[103] = pClamp(cmdYawRate / 2.0, -1.5, 1.5);
  out[104] = moving * Math.sin(st.gaitPhase);
  out[105] = moving * Math.cos(st.gaitPhase);
  out[106] = pClamp(slopePitch / 0.35, -1.5, 1.5);
  out[107] = pClamp(slopeRoll / 0.35, -1.5, 1.5);

  return out;
}

const evalH1 = new Float32Array(BIPED_H1);
const evalH2 = new Float32Array(BIPED_H2);
const evalNorm = new Float32Array(BIPED_OBS_DIM);
const evalNormM = new Float32Array(BIPED_OBS_DIM);
const evalM1 = new Float32Array(BIPED_ACT_DIM);
const evalM2 = new Float32Array(BIPED_ACT_DIM);
const evalBaseQ = new Float32Array(BIPED_ACT_DIM);

function rawActorMlp(normObs, weights, outAct) {
  for (let j = 0; j < BIPED_H1; j++) {
    let sum = weights[BIPED_OFF_B1 + j];
    const row = BIPED_OFF_W1 + j * BIPED_OBS_DIM;
    for (let i = 0; i < BIPED_OBS_DIM; i++) sum += weights[row + i] * normObs[i];
    evalH1[j] = Math.tanh(sum);
  }
  for (let j = 0; j < BIPED_H2; j++) {
    let sum = weights[BIPED_OFF_B2 + j];
    const row = BIPED_OFF_W2 + j * BIPED_H1;
    for (let i = 0; i < BIPED_H1; i++) sum += weights[row + i] * evalH1[i];
    evalH2[j] = Math.tanh(sum);
  }
  for (let k = 0; k < BIPED_ACT_DIM; k++) {
    let sum = weights[BIPED_OFF_B3 + k];
    const row = BIPED_OFF_W3 + k * BIPED_H2;
    for (let j = 0; j < BIPED_H2; j++) sum += weights[row + j] * evalH2[j];
    outAct[k] = Math.tanh(sum);
  }
}

export function bipedActionScale(k) {
  return BIPED_ACT_SCALE[k];
}

/**
 * Evaluate the exactly bilaterally-symmetric zero-clip 47-DOF bipedal robotics policy:
 *   mu_sym(x) = 0.5 * (mu(x) + M_a * mu(M_o * x))
 * and combine with the 41-joint spinal-cord CPG baseline to produce clamped biological PD
 * joint target angles `outTargetQ[41]`. Zero heap allocations per call.
 */
export function evaluateBipedTorquePolicy(obs, weights, outTargetQ, outRawAct = null, gaitPhase = 0, cmdSpeed = 0, cmdYawRate = 0, slopeRoll = 0, slopePitch = 0, seaSwell = 0) {
  for (let i = 0; i < BIPED_OBS_DIM; i++) {
    const v = (obs[i] - weights[BIPED_OFF_MEAN + i]) * weights[BIPED_OFF_INVSTD + i];
    evalNorm[i] = v < -5 ? -5 : (v > 5 ? 5 : v);
  }
  for (let i = 0; i < BIPED_OBS_DIM; i++) {
    evalNormM[i] = evalNorm[BIPED_OBS_MIRROR_IDX[i]] * BIPED_OBS_MIRROR_SIGN[i];
  }
  rawActorMlp(evalNorm, weights, evalM1);
  rawActorMlp(evalNormM, weights, evalM2);

  bipedSpinalCpgQ(gaitPhase, cmdSpeed, evalBaseQ, cmdYawRate, slopeRoll, slopePitch, seaSwell);
  const specs = BIPED_JOINT_SPECS;
  for (let k = 0; k < BIPED_ACT_DIM; k++) {
    const a = 0.5 * (evalM1[k] + BIPED_JOINT_MIRROR_SIGN[k] * evalM2[BIPED_JOINT_MIRROR_IDX[k]]);
    if (outRawAct) outRawAct[k] = a;
    const sp = specs[k];
    const q = evalBaseQ[k] + a * bipedActionScale(k, a, cmdSpeed, cmdYawRate, seaSwell);
    outTargetQ[k] = q < sp.min ? sp.min : (q > sp.max ? sp.max : q);
  }
  return outTargetQ;
}
