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
  // 0..2: lumbar pitch, roll, yaw (ab-braced sagittal pitch prevents -17 deg collapse; full roll/yaw for waves & sharp turns!)
  0.26, 0.32, 0.32,
  // 3..5: thorax pitch, roll, yaw (ab-braced sagittal pitch prevents +21 deg hunch; full roll/yaw for waves & sharp turns!)
  0.24, 0.32, 0.38,
  // 6..8: neck pitch, roll, yaw
  0.32, 0.28, 0.35,
  // 9..15: left leg (hip p/r/y, knee, ankle p/r, toe pitch)
  1.10, 0.55, 0.45, 1.30, 0.70, 0.42, 0.28,
  // 16..22: right leg
  1.10, 0.55, 0.45, 1.30, 0.70, 0.42, 0.28,
  // 23..31: left arm (clav elev/protr, sh p/r/y, elbow, forearm twist, wrist p/r)
  0.14, 0.14, 0.36, 0.18, 0.28, 0.32, 0.30, 0.28, 0.20,
  // 32..40: right arm
  0.14, 0.14, 0.36, 0.18, 0.28, 0.32, 0.30, 0.28, 0.20,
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
  const TWO_PI = Math.PI * 2;
  const wrapAngle = (a) => {
    let d = a % TWO_PI;
    if (d > Math.PI) d -= TWO_PI;
    if (d < -Math.PI) d += TWO_PI;
    return d;
  };
  const phaseBump = (phi, center, width) => {
    const d = wrapAngle(phi - center) / width;
    return Math.exp(-d * d);
  };

  // Real human Perry/Winter biomechanical gait harmonics (Left phase = gaitPhase, Right phase = gaitPhase + pi):
  //   0.00*pi: Heel-strike (extended knee ~10 deg, dorsiflexed ankle -> heel touches first!)
  //   0.50*pi: Mid-stance tall vault (knee near ~10-14 deg as pelvis vaults over stance foot)
  //   0.92*pi: Terminal stance HEEL-OFF PUSH-OFF (calf plantarflexion lifts heel while metatarsal ball-of-foot
  //            flexes 40-48 deg ON THE COBBLESTONES!)
  //   1.50*pi: Mid-swing (crisp 62-78 deg knee fold clears cobblestones cleanly before extending for next strike!)
  const hipAmp   = ramp * (0.20 + 0.115 * spd);
  const kneeSw   = ramp * (0.60 + 0.145 * spd);
  const kneeSt   = 0.095 + ramp * (0.025 + 0.022 * spd) + crouchSea;
  const ankleSw  = ramp * 0.16;
  const anklePo  = ramp * (0.23 + 0.070 * spd + 0.06 * runFrac);
  const toeBreak = ramp * (0.66 + 0.085 * spd);

  // Natural human arm-swing arc (Murray 1967 / Winter 2009) with athletic sprint elbow pumping (~70-90 deg) & breeches clearance:
  const armAmp   = ramp * (0.19 + 0.125 * spd + 0.32 * runFrac);
  const elbowDef = 0.20 + ramp * (0.11 + 1.02 * runFrac);
  const armLead = 1.18 - 0.36 * runFrac;
  const cArm = Math.cos(gaitPhase + armLead);
  const sArm = Math.sin(gaitPhase + armLead);

  const phL = gaitPhase;
  const phR = gaitPhase + Math.PI;
  const swL = Math.max(0, -sPh);
  const swR = Math.max(0,  sPh);
  // Gentle neuromuscular phase-lead (+0.12*pi swing knee, +0.10*pi heel-off/ball-of-foot push-off)
  // keeps resumed policy 100% in-distribution while pulling knee extension earlier before heel-strike
  // and keeping calf/ball-of-foot push-off firmly grounded on the cobblestones!
  // Gentle neuromuscular phase-lead on solid ground (pulls knee extension crisp before heel-strike & keeps
  // ball-of-foot push-off grounded), tapering smoothly to soft sea-legs knee compliance on rolling ship decks!
  const landLead = pClamp(1.0 - Math.max(seaSwell, absRoll) * 10.0, 0, 1);
  const swKneeL = Math.max(0, -Math.sin(phL + 0.14 * landLead * Math.PI));
  const swKneeR = Math.max(0, -Math.sin(phR + 0.14 * landLead * Math.PI));
  const poAnkL  = Math.max(0, -Math.cos(phL + 0.12 * landLead * Math.PI));
  const poAnkR  = Math.max(0, -Math.cos(phR + 0.12 * landLead * Math.PI));
  const poToeL  = phaseBump(phL, (0.92 - 0.10 * landLead) * Math.PI, 0.26 * Math.PI);
  const poToeR  = phaseBump(phR, (0.92 - 0.10 * landLead) * Math.PI, 0.26 * Math.PI);

  // 3. Articulated 2-Segment Spine: proud upright/slight-forward walk (~4-5 deg) & athletic sprint drive (~12-14 deg) + contrapposto twist!
  const sprintLean = Math.min(0.24, 0.055 + 0.0115 * spd * spd);
  outQ[BIPED_J.LUMBAR_PITCH] = specs[BIPED_J.LUMBAR_PITCH].def + leanRamp * sprintLean * 0.48;
  outQ[BIPED_J.THORAX_PITCH] = specs[BIPED_J.THORAX_PITCH].def + leanRamp * sprintLean * 0.52;
  outQ[BIPED_J.NECK_PITCH]   = -leanRamp * sprintLean * 0.68;

  // Natural lateral lumbar counter-flexion over stance leg + subtle inward centripetal banking on flat turns!
  // LUMBAR/THORAX_ROLL axis is [0, 0, -1], so positive roll leans LEFT (+X, into +steer left turn)!
  const turnBank = Math.abs(sRoll) < 0.08 ? pClamp((spd * steer) / 9.81 * 0.24, -0.10, 0.10) * ramp : 0;
  outQ[BIPED_J.LUMBAR_ROLL]  = pClamp(sRoll * 0.34 - ramp * 0.055 * sPh + turnBank * 0.55, -0.38, 0.38);
  outQ[BIPED_J.THORAX_ROLL]  = pClamp(sRoll * 0.40 + ramp * 0.035 * sPh + turnBank * 0.45, -0.38, 0.38);
  // Contrapposto spinal counter-rotation: when left leg swings forward (cPh > 0), right shoulder/ribcage rotates forward (-YAW)!
  const twistAmp = ramp * (0.085 + 0.045 * spd);
  const yawAmp = steer * ramp;
  outQ[BIPED_J.LUMBAR_YAW]   = pClamp(-twistAmp * 0.38 * cPh + yawAmp * 0.07, -0.40, 0.40);
  outQ[BIPED_J.THORAX_YAW]   = pClamp(-twistAmp * 0.68 * cPh + yawAmp * 0.12, -0.50, 0.50);
  // 3-DOF Skull gaze stabilization: head counter-twists against ribcage so eyes stay locked smoothly ahead (and look into turns!)
  outQ[BIPED_J.NECK_YAW]     = pClamp(twistAmp * 0.85 * cPh + steer * 0.25, -0.85, 0.85);

  // 4. Lower Limbs: Full Hip Extension -> Crisp Knee Bend -> Grounded Heel-Off Plantarflexion & Ball-of-Foot Flex!
  const hipAmpL = hipAmp * (1 - 0.14 * pClamp(steer, -1.2, 1.2));
  const hipAmpR = hipAmp * (1 + 0.14 * pClamp(steer, -1.2, 1.2));
  outQ[BIPED_J.HIP_L_PITCH]   = pClamp(0.10 + (crouchSea + kneeBiasL) * 0.45 + hipAmpL * cPh + 0.12 * swL * ramp, -0.36, 1.85);
  outQ[BIPED_J.HIP_R_PITCH]   = pClamp(0.10 + (crouchSea + kneeBiasR) * 0.45 - hipAmpR * cPh + 0.12 * swR * ramp, -0.36, 1.85);
  // Pure Newtonian foot-friction steering (verified -sin(gaitPhase) stance-pivot unwinding, bit-exact L/R symmetric!)
  outQ[BIPED_J.HIP_L_YAW]     = pClamp(-0.32 * yawAmp * sPh, -0.42, 0.42);
  outQ[BIPED_J.HIP_R_YAW]     = pClamp(-0.32 * yawAmp * sPh, -0.42, 0.42);
  outQ[BIPED_J.KNEE_L]        = pClamp(kneeSt + kneeBiasL + kneeSw * swKneeL, 0.04, 2.25);
  outQ[BIPED_J.KNEE_R]        = pClamp(kneeSt + kneeBiasR + kneeSw * swKneeR, 0.04, 2.25);
  outQ[BIPED_J.ANKLE_L_PITCH] = pClamp(0.085 + (crouchSea + kneeBiasL) * 0.40 + ankleSw * swKneeL - anklePo * poAnkL + leanRamp * (1 - ramp) * 0.055, -0.82, 0.65);
  outQ[BIPED_J.ANKLE_R_PITCH] = pClamp(0.085 + (crouchSea + kneeBiasR) * 0.40 + ankleSw * swKneeR - anklePo * poAnkR + leanRamp * (1 - ramp) * 0.055, -0.82, 0.65);
  // Articulated MTP toe-break: toes dorsiflex sharply (+40..50 deg) DURING late-stance heel-off while forefoot stays planted!
  outQ[BIPED_J.TOE_L_PITCH]   = pClamp(toeBreak * poToeL + 0.05 * swKneeL * ramp, -0.15, 0.92);
  outQ[BIPED_J.TOE_R_PITCH]   = pClamp(toeBreak * poToeR + 0.05 * swKneeR * ramp, -0.15, 0.92);

  // 5. Full 9-DOF Upper Limbs: clavicle glide, 3-DOF reciprocal opposite arm swing & clean breeches clearance!
  const clavPro = ramp * (0.08 + 0.040 * spd);
  outQ[BIPED_J.CLAVICLE_L_ELEV]     = ramp * (0.03 + 0.05 * runFrac + 0.03 * Math.max(0, -cArm));
  outQ[BIPED_J.CLAVICLE_R_ELEV]     = ramp * (0.03 + 0.05 * runFrac + 0.03 * Math.max(0,  cArm));
  outQ[BIPED_J.CLAVICLE_L_PROTRACT] = pClamp(0.02 - clavPro * cArm, -0.24, 0.30);
  outQ[BIPED_J.CLAVICLE_R_PROTRACT] = pClamp(0.02 + clavPro * cArm, -0.24, 0.30);

  outQ[BIPED_J.SHOULDER_L_PITCH] = 0.04 - armAmp * cArm;
  outQ[BIPED_J.SHOULDER_R_PITCH] = 0.04 + armAmp * cArm;
  // Natural deltoid gravity-compensated clearance (actual hanging angle ~16-19 deg -> hands clear 24 cm breeches!)
  outQ[BIPED_J.SHOULDER_L_ROLL]  = 0.22 + ramp * (0.075 + 0.04 * runFrac);
  outQ[BIPED_J.SHOULDER_R_ROLL]  = 0.22 + ramp * (0.075 + 0.04 * runFrac);
  // Neutral humerus alignment so bent forearms swing parallel beside (never slicing into) doublet/breeches!
  outQ[BIPED_J.SHOULDER_L_YAW]   = 0.00 + ramp * 0.03 * Math.max(0, cArm);
  outQ[BIPED_J.SHOULDER_R_YAW]   = 0.00 + ramp * 0.03 * Math.max(0, -cArm);

  // Dynamic anti-phase elbow bend (forward-swinging arm bends slightly deeper, back-swinging arm opens smoothly!)
  const elbowSwing = 0.16 + 0.14 * runFrac;
  outQ[BIPED_J.ELBOW_L]          = pClamp(elbowDef + ramp * elbowSwing * (-cArm), 0.10, 2.20);
  outQ[BIPED_J.ELBOW_R]          = pClamp(elbowDef + ramp * elbowSwing * ( cArm), 0.10, 2.20);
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

export function bipedActionScale(k, actVal, cmdSpeed = 0, cmdYawRate = 0, seaSwell = 0) {
  if (k === BIPED_J.LUMBAR_PITCH || k === BIPED_J.THORAX_PITCH) {
    const heelWalk = (cmdSpeed > 1.0 && seaSwell > 0.22) ? pClamp((seaSwell - 0.22) / 0.08, 0, 1) : 0;
    const sprintFwd = (k === BIPED_J.THORAX_PITCH && actVal > 0 && cmdSpeed > 2.0)
      ? pClamp((cmdSpeed - 2.0) / 1.4, 0, 1) * Math.max(0, 1.0 - Math.abs(cmdYawRate) * 1.4)
      : 0;
    return BIPED_ACT_SCALE[k] + (k === BIPED_J.THORAX_PITCH ? 0.14 : 0.12) * Math.max(sprintFwd, heelWalk);
  }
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
