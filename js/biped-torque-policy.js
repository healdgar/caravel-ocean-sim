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
export const BIPED_H1 = 80;
export const BIPED_H2 = 80;
export const BIPED_ACT_DIM = BIPED_NUM_JOINTS; // 41 actuated biological joints

// Full-authority residual action scaling around spinal CPG baseline (rad per unit tanh policy output)
export const BIPED_ACT_SCALE = new Float32Array([
  // 0..2: lumbar pitch, roll, yaw
  0.38, 0.32, 0.32,
  // 3..5: thorax pitch, roll, yaw
  0.38, 0.32, 0.38,
  // 6..8: neck pitch, roll, yaw
  0.32, 0.28, 0.35,
  // 9..15: left leg (hip p/r/y, knee, ankle p/r, toe pitch)
  1.10, 0.55, 0.45, 1.30, 0.70, 0.42, 0.28,
  // 16..22: right leg
  1.10, 0.55, 0.45, 1.30, 0.70, 0.42, 0.28,
  // 23..31: left arm (clav elev/protr, sh p/r/y, elbow, forearm twist, wrist p/r)
  0.14, 0.14, 0.48, 0.45, 0.35, 0.42, 0.35, 0.32, 0.22,
  // 32..40: right arm
  0.14, 0.14, 0.48, 0.45, 0.35, 0.42, 0.35, 0.32, 0.22,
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
 * Natural biomechanical gait frequency (Hz) from desired horizontal speed (m/s).
 * Standing still -> 0 Hz; stroll -> ~0.86 Hz; brisk walk -> ~1.12 Hz; athletic run -> ~1.55 Hz.
 */
export function bipedGaitFrequencyHz(cmdSpeed) {
  if (cmdSpeed < 0.12) return 0;
  return 0.78 + 0.175 * Math.min(5.2, cmdSpeed);
}

/**
 * Cinematic 41-joint Biological Spinal-Cord Central Pattern Generator (CPG) baseline (ZERO animation clips!).
 * Synthesizes natural contrapposto lumbar/thoracic counter-rotation, clavicle glide, 3-DOF shoulder/forearm/wrist
 * follow-through, gaze-stabilized 3-DOF head/neck, metatarsal toe-break roll-through, subtle-walk/athletic-sprint
 * APA forward lean, flat-sole sea-legs counter-roll, and in-phase Newtonian hip-yaw steering.
 * Alone (open-loop without the trained neural balance policy), this 47-DOF floating-base body immediately
 * collapses under gravity; the trained neural policy adds closed-loop 3D balance & capture-point torques.
 */
export function bipedSpinalCpgQ(gaitPhase, cmdSpeed, outQ, cmdYawRate = 0, slopeRoll = 0) {
  const specs = BIPED_JOINT_SPECS;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) outQ[j] = specs[j].def;
  const steer = pClamp(cmdYawRate, -1.7, 1.7);

  // 1. Vestibular sea-legs & cross-slope reflex (plumb-line-centered 50/50 weight distribution on 16-deg ship heel!):
  //    On a deck heeled by sRoll, felt gravity pulls sideways by tan(sRoll) (~0.28 m at CoM height 1.0 m).
  //    Shifting BOTH legs downhill by ~0.85*sRoll (with flat-sole ankle counter-roll -hipDelta*0.95) while
  //    counter-leaning lumbar+thorax uphill keeps the gravity plumb line DEAD CENTER between both boots!
  const sRoll = pClamp(slopeRoll, -0.36, 0.36);
  const absRoll = Math.abs(sRoll);
  const wideSea = Math.max(0, absRoll - 0.05) * 0.45;
  const crouchSea = Math.max(0, absRoll - 0.05) * 0.55;
  const hipLDelta = wideSea - sRoll * 0.85;
  const hipRDelta = wideSea + sRoll * 0.85;
  // Equalize vertical foot reach when legs are splayed asymmetrically (cos(hipL) vs cos(hipR)) so BOTH boots sit flush!
  const hipLAbs = Math.abs(specs[BIPED_J.HIP_L_ROLL].def + hipLDelta);
  const hipRAbs = Math.abs(specs[BIPED_J.HIP_R_ROLL].def + hipRDelta);
  const lenDiff = Math.cos(hipRAbs) - Math.cos(hipLAbs); // >0 if R leg reaches lower than L leg
  const kneeBiasL = Math.max(0, -lenDiff * 2.0);
  const kneeBiasR = Math.max(0,  lenDiff * 2.0);

  outQ[BIPED_J.HIP_L_ROLL]    = pClamp(specs[BIPED_J.HIP_L_ROLL].def + hipLDelta, -0.34, 0.78);
  outQ[BIPED_J.HIP_R_ROLL]    = pClamp(specs[BIPED_J.HIP_R_ROLL].def + hipRDelta, -0.34, 0.78);
  outQ[BIPED_J.ANKLE_L_ROLL]  = pClamp(-hipLDelta * 0.95, -0.44, 0.44);
  outQ[BIPED_J.ANKLE_R_ROLL]  = pClamp(-hipRDelta * 0.95, -0.44, 0.44);
  outQ[BIPED_J.KNEE_L]        = pClamp(specs[BIPED_J.KNEE_L].def + crouchSea + kneeBiasL, 0, 2.3);
  outQ[BIPED_J.KNEE_R]        = pClamp(specs[BIPED_J.KNEE_R].def + crouchSea + kneeBiasR, 0, 2.3);
  outQ[BIPED_J.HIP_L_PITCH]   = specs[BIPED_J.HIP_L_PITCH].def + (crouchSea + kneeBiasL) * 0.50;
  outQ[BIPED_J.HIP_R_PITCH]   = specs[BIPED_J.HIP_R_PITCH].def + (crouchSea + kneeBiasR) * 0.50;
  outQ[BIPED_J.ANKLE_L_PITCH] = specs[BIPED_J.ANKLE_L_PITCH].def + (crouchSea + kneeBiasL) * 0.45;
  outQ[BIPED_J.ANKLE_R_PITCH] = specs[BIPED_J.ANKLE_R_PITCH].def + (crouchSea + kneeBiasR) * 0.45;
  // Distribute counter-lean gracefully across lumbar (45%) and thoracic (55%) spine + head horizon level
  outQ[BIPED_J.LUMBAR_ROLL]   = pClamp(sRoll * 0.34, -0.38, 0.38);
  outQ[BIPED_J.THORAX_ROLL]   = pClamp(sRoll * 0.40, -0.38, 0.38);
  outQ[BIPED_J.NECK_ROLL]     = pClamp(-sRoll * 0.16, -0.35, 0.35);

  if (cmdSpeed < 0.12) {
    outQ[BIPED_J.THORAX_YAW] = pClamp(steer * 0.08, -0.32, 0.32);
    outQ[BIPED_J.NECK_YAW]   = pClamp(steer * 0.22, -0.65, 0.65);
    return outQ;
  }

  const spd = pClamp(cmdSpeed, 0, 4.8);
  // 2. Anticipatory Postural Adjustment (APA): forward lean starts BEFORE full stride, subtle for walking (~4-5 deg),
  //    deepening quadratically into an athletic sprint drive (~14-16 deg) split smoothly across lumbar & thorax!
  const leanRamp = pClamp((spd - 0.06) / 0.35, 0, 1);
  const ramp = pClamp((spd - 0.22) / 0.75, 0, 1);
  const runFrac = pClamp((spd - 2.0) / 1.8, 0, 1);
  const sPh = Math.sin(gaitPhase);
  const cPh = Math.cos(gaitPhase);

  const hipAmp   = ramp * (0.20 + 0.115 * spd);
  const kneeSw   = ramp * (0.50 + 0.140 * spd);
  const kneeSt   = 0.14 + ramp * (0.04 + 0.03 * spd) + crouchSea;
  const ankleSw  = ramp * 0.16;
  const anklePo  = ramp * (0.20 + 0.065 * spd);
  const armAmp   = ramp * (0.34 + 0.175 * spd);
  const elbowDef = 0.28 + ramp * Math.min(1.12, spd * 0.26);
  // Speed-dependent mechanical phase lead compensates for the 3.5 kg arm's damped pendulum + filter lag
  // (~150 ms on walk, ~50 ms on run) so the opposite hand peaks forward AT exact contralateral heel-strike!
  const armLead = 1.25 - 0.40 * runFrac;
  const cArm = Math.cos(gaitPhase + armLead);
  const sArm = Math.sin(gaitPhase + armLead);

  // Left swing when sPh < 0 (mid-swing 3pi/2), right swing when sPh > 0 (mid-swing pi/2)
  const swL = Math.max(0, -sPh);
  const swR = Math.max(0,  sPh);
  // Late-stance heel-rise & toe-off push-off (L peaks near pi where cPh = -1, R peaks near 0 where cPh = +1)
  const poL = Math.max(0, -cPh);
  const poR = Math.max(0,  cPh);

  // 3. Articulated 2-Segment Spine: organic S-curve forward lean, Trendelenburg lateral sway & contrapposto counter-twist!
  const sprintLean = Math.min(0.25, 0.025 + 0.0145 * spd * spd);
  outQ[BIPED_J.LUMBAR_PITCH] = specs[BIPED_J.LUMBAR_PITCH].def + leanRamp * sprintLean * 0.44;
  outQ[BIPED_J.THORAX_PITCH] = specs[BIPED_J.THORAX_PITCH].def + leanRamp * sprintLean * 0.56;
  outQ[BIPED_J.NECK_PITCH]   = -leanRamp * sprintLean * 0.68;

  // Natural lateral lumbar counter-flexion over stance leg + upper-ribcage leveling
  outQ[BIPED_J.LUMBAR_ROLL]  = pClamp(sRoll * 0.34 - ramp * 0.055 * sPh, -0.38, 0.38);
  outQ[BIPED_J.THORAX_ROLL]  = pClamp(sRoll * 0.40 + ramp * 0.035 * sPh, -0.38, 0.38);
  // Contrapposto spinal counter-rotation: when left leg swings forward (cPh > 0), right shoulder/ribcage rotates forward (-YAW)!
  const twistAmp = ramp * (0.08 + 0.045 * spd);
  const yawAmp = steer * ramp;
  outQ[BIPED_J.LUMBAR_YAW]   = pClamp(-twistAmp * 0.38 * cPh + yawAmp * 0.07, -0.40, 0.40);
  outQ[BIPED_J.THORAX_YAW]   = pClamp(-twistAmp * 0.68 * cPh + yawAmp * 0.12, -0.50, 0.50);
  // 3-DOF Skull gaze stabilization: head counter-twists against ribcage so eyes stay locked smoothly ahead (and look into turns!)
  outQ[BIPED_J.NECK_YAW]     = pClamp(twistAmp * 0.85 * cPh + steer * 0.25, -0.85, 0.85);

  // 4. Lower Limbs + Articulated Metatarsal Toe-Break Roll-Through + Bilaterally-Symmetric Newtonian Steering!
  //    Outer leg takes a slightly longer stride + stance-foot pivot (-sin(phase)) smoothly turns pelvis in the commanded direction!
  const hipAmpL = hipAmp * (1 - 0.14 * pClamp(steer, -1.2, 1.2));
  const hipAmpR = hipAmp * (1 + 0.14 * pClamp(steer, -1.2, 1.2));
  outQ[BIPED_J.HIP_L_PITCH]   = 0.10 + (crouchSea + kneeBiasL) * 0.45 + hipAmpL * cPh + 0.12 * swL * ramp;
  outQ[BIPED_J.HIP_R_PITCH]   = 0.10 + (crouchSea + kneeBiasR) * 0.45 - hipAmpR * cPh + 0.12 * swR * ramp;
  // Pure Newtonian foot-friction steering (verified -sin(gaitPhase) stance-pivot unwinding, bit-exact L/R symmetric!)
  outQ[BIPED_J.HIP_L_YAW]     = pClamp(-0.32 * yawAmp * sPh, -0.42, 0.42);
  outQ[BIPED_J.HIP_R_YAW]     = pClamp(-0.32 * yawAmp * sPh, -0.42, 0.42);
  outQ[BIPED_J.KNEE_L]        = kneeSt + kneeBiasL + kneeSw * swL;
  outQ[BIPED_J.KNEE_R]        = kneeSt + kneeBiasR + kneeSw * swR;
  outQ[BIPED_J.ANKLE_L_PITCH] = 0.06 + (crouchSea + kneeBiasL) * 0.40 + ankleSw * swL - anklePo * poL - leanRamp * (1 - ramp) * 0.06;
  outQ[BIPED_J.ANKLE_R_PITCH] = 0.06 + (crouchSea + kneeBiasR) * 0.40 + ankleSw * swR - anklePo * poR - leanRamp * (1 - ramp) * 0.06;
  // Articulated MTP toe-break: toes dorsiflex cleanly during late-stance heel-rise so the foot rolls over the ball!
  const toeBreak = ramp * (0.28 + 0.10 * spd);
  outQ[BIPED_J.TOE_L_PITCH]   = pClamp(toeBreak * poL + 0.06 * swL * ramp, -0.15, 0.85);
  outQ[BIPED_J.TOE_R_PITCH]   = pClamp(toeBreak * poR + 0.06 * swR * ramp, -0.15, 0.85);

  // 5. Full 9-DOF Upper Limbs: clavicle glide, 3-DOF reciprocal opposite arm swing + inward arc, pronation & wrist follow-through!
  const clavPro = ramp * (0.08 + 0.040 * spd);
  outQ[BIPED_J.CLAVICLE_L_ELEV]     = ramp * (0.03 + 0.05 * runFrac + 0.03 * Math.max(0, -cArm));
  outQ[BIPED_J.CLAVICLE_R_ELEV]     = ramp * (0.03 + 0.05 * runFrac + 0.03 * Math.max(0,  cArm));
  outQ[BIPED_J.CLAVICLE_L_PROTRACT] = pClamp(0.02 - clavPro * cArm, -0.24, 0.30);
  outQ[BIPED_J.CLAVICLE_R_PROTRACT] = pClamp(0.02 + clavPro * cArm, -0.24, 0.30);

  outQ[BIPED_J.SHOULDER_L_PITCH] = 0.06 - armAmp * cArm;
  outQ[BIPED_J.SHOULDER_R_PITCH] = 0.06 + armAmp * cArm;
  outQ[BIPED_J.SHOULDER_L_ROLL]  = 0.10 + ramp * (0.03 + 0.06 * runFrac) + 0.04 * swR * ramp;
  outQ[BIPED_J.SHOULDER_R_ROLL]  = 0.10 + ramp * (0.03 + 0.06 * runFrac) + 0.04 * swL * ramp;
  // Natural humerus internal rotation on forward arm swing (hands arc gently toward chest midline instead of stiff robot planes!)
  outQ[BIPED_J.SHOULDER_L_YAW]   = -0.10 - ramp * (0.10 + 0.14 * runFrac) * Math.max(0, -cArm);
  outQ[BIPED_J.SHOULDER_R_YAW]   = -0.10 - ramp * (0.10 + 0.14 * runFrac) * Math.max(0,  cArm);

  // Dynamic anti-phase elbow bend (forward-swinging arm bends deeper, back-swinging arm opens slightly!)
  outQ[BIPED_J.ELBOW_L]          = pClamp(elbowDef + ramp * 0.28 * (-cArm), 0.10, 2.20);
  outQ[BIPED_J.ELBOW_R]          = pClamp(elbowDef + ramp * 0.28 * ( cArm), 0.10, 2.20);
  // Radioulnar pronation/supination: soft semi-pronation on walk, thumbs-up athletic neutral on sprint!
  outQ[BIPED_J.FOREARM_L_TWIST]  = -0.20 + 0.16 * runFrac + 0.09 * ramp * (-cArm);
  outQ[BIPED_J.FOREARM_R_TWIST]  = -0.20 + 0.16 * runFrac + 0.09 * ramp * ( cArm);
  // Phase-lagged wrist inertial follow-through (gives hands fluid, weighted cinematic motion!)
  outQ[BIPED_J.WRIST_L_PITCH]    = 0.04 - 0.11 * ramp * sArm;
  outQ[BIPED_J.WRIST_R_PITCH]    = 0.04 + 0.11 * ramp * sArm;
  outQ[BIPED_J.WRIST_L_ROLL]     = -0.04 * ramp * cArm;
  outQ[BIPED_J.WRIST_R_ROLL]     =  0.04 * ramp * cArm;
  return outQ;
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
  out[4] = pClamp((vwx * ch - vwz * sh) / 4.0, -2.5, 2.5);
  out[5] = pClamp(vwy / 4.0, -2.5, 2.5);
  out[6] = pClamp((vwx * sh + vwz * ch) / 4.0, -2.5, 2.5);

  out[7] = pClamp(st.v0[0] / 4.0, -2.5, 2.5);
  out[8] = pClamp(st.v0[1] / 4.0, -2.5, 2.5);
  out[9] = pClamp(st.v0[2] / 4.0, -2.5, 2.5);

  const specs = BIPED_JOINT_SPECS;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    out[10 + j] = pClamp(st.q[j] - specs[j].def, -2.5, 2.5);
    out[51 + j] = pClamp(st.qd[j] / 8.0, -2.5, 2.5);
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
  out[102] = pClamp(cmdSpeed / 4.0, -0.5, 1.5);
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

/**
 * Evaluate the exactly bilaterally-symmetric zero-clip 47-DOF bipedal robotics policy:
 *   mu_sym(x) = 0.5 * (mu(x) + M_a * mu(M_o * x))
 * and combine with the 41-joint spinal-cord CPG baseline to produce clamped biological PD
 * joint target angles `outTargetQ[41]`. Zero heap allocations per call.
 */
export function evaluateBipedTorquePolicy(obs, weights, outTargetQ, outRawAct = null, gaitPhase = 0, cmdSpeed = 0, cmdYawRate = 0, slopeRoll = 0) {
  for (let i = 0; i < BIPED_OBS_DIM; i++) {
    const v = (obs[i] - weights[BIPED_OFF_MEAN + i]) * weights[BIPED_OFF_INVSTD + i];
    evalNorm[i] = v < -5 ? -5 : (v > 5 ? 5 : v);
  }
  for (let i = 0; i < BIPED_OBS_DIM; i++) {
    evalNormM[i] = evalNorm[BIPED_OBS_MIRROR_IDX[i]] * BIPED_OBS_MIRROR_SIGN[i];
  }
  rawActorMlp(evalNorm, weights, evalM1);
  rawActorMlp(evalNormM, weights, evalM2);

  bipedSpinalCpgQ(gaitPhase, cmdSpeed, evalBaseQ, cmdYawRate, slopeRoll);
  const specs = BIPED_JOINT_SPECS;
  for (let k = 0; k < BIPED_ACT_DIM; k++) {
    const a = 0.5 * (evalM1[k] + BIPED_JOINT_MIRROR_SIGN[k] * evalM2[BIPED_JOINT_MIRROR_IDX[k]]);
    if (outRawAct) outRawAct[k] = a;
    const sp = specs[k];
    const q = evalBaseQ[k] + a * BIPED_ACT_SCALE[k];
    outTargetQ[k] = q < sp.min ? sp.min : (q > sp.max ? sp.max : q);
  }
  return outTargetQ;
}
