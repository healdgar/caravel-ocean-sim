// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Full 47-DOF Floating-Base Featherstone Articulated Body Algorithm (ABA) Cinematic Bipedal Physics Engine
// for Waterworld's 206-bone humanoid skeleton (js/crew-skeleton.js + js/human-skeleton-physics.js).
//
// Zero baked walk/run animation clips, zero upright skyhooks, zero kinematic root cheats:
//   - 6-DOF floating-base pelvis (3D position + unit quaternion + spatial velocity)
//   - 41 actuated biological 1-DOF revolute joints:
//       * Articulated 2-segment spine: Lumbar (3 DOF) + Thoracic ribcage (3 DOF)
//       * Full 3-DOF cervical spine & skull (pitch, roll, yaw)
//       * Bilateral 7-DOF legs: 3-DOF hip + knee + 2-DOF ankle + articulated MTP toe-break joint
//       * Bilateral 9-DOF arms: 2-DOF clavicle/scapula + 3-DOF glenohumeral shoulder + elbow
//         + radioulnar forearm pronation/supination + 2-DOF anatomical wrist
//   - Paired with js/hand-torque-sim.js (20 DOF/hand = 40 finger/thumb DOFs -> 87 total physical DOFs!)
//   - Real De Leva (1996) / Winter anthropometric masses & 3D inertia tensors summing to 76.0 kg (M) / 62.5 kg (F)
//   - Real heel + articulated forefoot/toe compliant contact + stick-slip Coulomb friction cone, plus
//     pelvis, thorax, head, knees, elbows, palms, and fingers ground/obstacle contacts
//   - Physical carried-object payload wrenches (buckets, barrels, crates, tools, taut rigging lines)
//   - Without active joint PD torques (tau = 0), gravity immediately collapses the body onto the ground/deck.

import { CREW_REST_MALE_PLACES, CREW_REST_FEMALE_PLACES, CREW_SLOT } from './crew-skeleton.js';
import { WORLD_GRAVITY_MPS2, COBBLE_FRICTION } from './world-physics-core.js';

export const BIPED_NUM_JOINTS = 41;
export const BIPED_NUM_BODIES = 1 + BIPED_NUM_JOINTS; // body 0 = floating pelvis, 1..41 = revolute links
export const BIPED_TOTAL_DOF  = 6 + BIPED_NUM_JOINTS; // 47 DOF core body (+ 40 DOF hands = 87 DOF total!)
export const BIPED_SUBSTEP_DT = 0.005; // 200 Hz symplectic Featherstone physics
export const BIPED_CONTROL_DT = 0.020; // 50 Hz neural robotics policy (4 substeps per policy tick)

// Actuated joint indices (0..40) — strictly bilaterally mirrored L/R sign conventions:
//   +pitch = forward swing / flexion (thigh/arm/spine/head forward, ankle/toe dorsiflex, knee/elbow flex, wrist palmar flex)
//   +roll  = outward abduction for limbs (L +X, R -X), left tilt for spine/neck, radial deviation for wrists
//   +yaw   = CCW left twist for spine/neck; outward/external rotation (or supination) for both L & R limbs!
export const BIPED_J = Object.freeze({
  // 0..2: Lumbar spine (L1-L5)
  LUMBAR_PITCH: 0,
  LUMBAR_ROLL: 1,
  LUMBAR_YAW: 2,
  // 3..5: Thoracic ribcage (T1-T12)
  THORAX_PITCH: 3,
  THORAX_ROLL: 4,
  THORAX_YAW: 5,
  // 6..8: Cervical spine & skull (C1-C7)
  NECK_PITCH: 6,
  NECK_ROLL: 7,
  NECK_YAW: 8,
  // 9..15: Left leg (3-DOF hip, knee, 2-DOF ankle, MTP toe-break)
  HIP_L_PITCH: 9,
  HIP_L_ROLL: 10,
  HIP_L_YAW: 11,
  KNEE_L: 12,
  ANKLE_L_PITCH: 13,
  ANKLE_L_ROLL: 14,
  TOE_L_PITCH: 15,
  // 16..22: Right leg (exact bilateral mirror)
  HIP_R_PITCH: 16,
  HIP_R_ROLL: 17,
  HIP_R_YAW: 18,
  KNEE_R: 19,
  ANKLE_R_PITCH: 20,
  ANKLE_R_ROLL: 21,
  TOE_R_PITCH: 22,
  // 23..31: Left arm (2-DOF clavicle, 3-DOF shoulder, elbow, forearm pronation/supination, 2-DOF wrist)
  CLAVICLE_L_ELEV: 23,
  CLAVICLE_L_PROTRACT: 24,
  SHOULDER_L_PITCH: 25,
  SHOULDER_L_ROLL: 26,
  SHOULDER_L_YAW: 27,
  ELBOW_L: 28,
  FOREARM_L_TWIST: 29,
  WRIST_L_PITCH: 30,
  WRIST_L_ROLL: 31,
  // 32..40: Right arm (exact bilateral mirror)
  CLAVICLE_R_ELEV: 32,
  CLAVICLE_R_PROTRACT: 33,
  SHOULDER_R_PITCH: 34,
  SHOULDER_R_ROLL: 35,
  SHOULDER_R_YAW: 36,
  ELBOW_R: 37,
  FOREARM_R_TWIST: 38,
  WRIST_R_PITCH: 39,
  WRIST_R_ROLL: 40,
});

// Named rigid-body indices in the 42-body Featherstone kinematic tree (zero magic numbers elsewhere!)
export const BIPED_BODY = Object.freeze({
  PELVIS: 0,
  LUMBAR: 3,
  THORAX: 6,
  HEAD: 9,
  THIGH_L: 12,
  SHIN_L: 13,
  FOOT_L: 15,
  TOE_L: 16,
  THIGH_R: 19,
  SHIN_R: 20,
  FOOT_R: 22,
  TOE_R: 23,
  CLAVICLE_L: 25,
  UPPERARM_L: 28,
  ELBOW_L: 29,
  FOREARM_L: 30,
  HAND_L: 32,
  CLAVICLE_R: 34,
  UPPERARM_R: 37,
  ELBOW_R: 38,
  FOREARM_R: 39,
  HAND_R: 41,
});

// Exact bilateral left-right symmetry index & sign maps for policy mirroring (all L<->R limb signs = +1!).
export const BIPED_JOINT_MIRROR_IDX = Object.freeze([
  0, 1, 2, 3, 4, 5, 6, 7, 8,
  16, 17, 18, 19, 20, 21, 22,
  9, 10, 11, 12, 13, 14, 15,
  32, 33, 34, 35, 36, 37, 38, 39, 40,
  23, 24, 25, 26, 27, 28, 29, 30, 31,
]);
export const BIPED_JOINT_MIRROR_SIGN = Object.freeze([
  1, -1, -1, 1, -1, -1, 1, -1, -1,
  1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, 1,
]);

// Joint biological parameters: [min, max, kp, kd, maxTau (N*m), arm (kg*m^2), def (rad)]
// Calibrated to human joint physiology (Winter / Anderson & Pandy / De Leva 1996) for fluid cinematic articulation.
export const BIPED_JOINT_SPECS = Object.freeze([
  // 0..2: Lumbar spine (L1-L5) — calibrated in series with thoracic ribcage for true human core stiffness
  { name: 'lumbar_pitch',  min: -0.42, max: 0.78, kp: 280, kd: 24,  maxTau: 210, arm: 0.032, def: 0.02 },
  { name: 'lumbar_roll',   min: -0.42, max: 0.42, kp: 255, kd: 22,  maxTau: 185, arm: 0.028, def: 0.00 },
  { name: 'lumbar_yaw',    min: -0.45, max: 0.45, kp: 165, kd: 15,  maxTau: 130, arm: 0.024, def: 0.00 },
  // 3..5: Thoracic ribcage (T1-T12)
  { name: 'thorax_pitch',  min: -0.38, max: 0.62, kp: 250, kd: 22,  maxTau: 185, arm: 0.028, def: 0.02 },
  { name: 'thorax_roll',   min: -0.42, max: 0.42, kp: 230, kd: 20,  maxTau: 165, arm: 0.025, def: 0.00 },
  { name: 'thorax_yaw',    min: -0.58, max: 0.58, kp: 155, kd: 14,  maxTau: 120, arm: 0.022, def: 0.00 },
  // 6..8: Cervical spine & skull (C1-C7)
  { name: 'neck_pitch',    min: -0.60, max: 0.70, kp: 46,  kd: 4.6, maxTau: 38,  arm: 0.012, def: -0.02 },
  { name: 'neck_roll',     min: -0.48, max: 0.48, kp: 42,  kd: 4.2, maxTau: 34,  arm: 0.012, def: 0.00 },
  { name: 'neck_yaw',      min: -1.15, max: 1.15, kp: 38,  kd: 3.8, maxTau: 30,  arm: 0.010, def: 0.00 },
  // 9..15: Left leg (3-DOF hip, knee, 2-DOF ankle, MTP toe-break)
  { name: 'hip_l_pitch',   min: -0.78, max: 2.25, kp: 215, kd: 18,  maxTau: 195, arm: 0.030, def: 0.08 },
  { name: 'hip_l_roll',    min: -0.36, max: 0.88, kp: 170, kd: 14,  maxTau: 140, arm: 0.025, def: 0.02 },
  { name: 'hip_l_yaw',     min: -0.52, max: 0.52, kp: 88,  kd: 8.8, maxTau: 78,  arm: 0.018, def: 0.00 },
  { name: 'knee_l',        min: 0.00,  max: 2.40, kp: 200, kd: 16,  maxTau: 175, arm: 0.025, def: 0.16 },
  { name: 'ankle_l_p',     min: -0.88, max: 0.68, kp: 135, kd: 11,  maxTau: 120, arm: 0.020, def: 0.08 },
  { name: 'ankle_l_r',     min: -0.46, max: 0.46, kp: 78,  kd: 7.8, maxTau: 68,  arm: 0.015, def: 0.00 },
  { name: 'toe_l_pitch',   min: -0.22, max: 0.96, kp: 58,  kd: 5.2, maxTau: 48,  arm: 0.014, def: 0.00 },
  // 16..22: Right leg
  { name: 'hip_r_pitch',   min: -0.78, max: 2.25, kp: 215, kd: 18,  maxTau: 195, arm: 0.030, def: 0.08 },
  { name: 'hip_r_roll',    min: -0.36, max: 0.88, kp: 170, kd: 14,  maxTau: 140, arm: 0.025, def: 0.02 },
  { name: 'hip_r_yaw',     min: -0.52, max: 0.52, kp: 88,  kd: 8.8, maxTau: 78,  arm: 0.018, def: 0.00 },
  { name: 'knee_r',        min: 0.00,  max: 2.40, kp: 200, kd: 16,  maxTau: 175, arm: 0.025, def: 0.16 },
  { name: 'ankle_r_p',     min: -0.88, max: 0.68, kp: 135, kd: 11,  maxTau: 120, arm: 0.020, def: 0.08 },
  { name: 'ankle_r_r',     min: -0.46, max: 0.46, kp: 78,  kd: 7.8, maxTau: 68,  arm: 0.015, def: 0.00 },
  { name: 'toe_r_pitch',   min: -0.22, max: 0.96, kp: 58,  kd: 5.2, maxTau: 48,  arm: 0.014, def: 0.00 },
  // 23..31: Left arm (clavicle 2 + shoulder 3 + elbow 1 + forearm twist 1 + wrist 2)
  { name: 'clav_l_elev',   min: -0.18, max: 0.42, kp: 68,  kd: 6.5, maxTau: 55,  arm: 0.014, def: 0.00 },
  { name: 'clav_l_protr',  min: -0.28, max: 0.34, kp: 62,  kd: 6.0, maxTau: 50,  arm: 0.014, def: 0.02 },
  { name: 'sh_l_pitch',    min: -1.30, max: 2.85, kp: 62,  kd: 5.8, maxTau: 62,  arm: 0.015, def: 0.04 },
  { name: 'sh_l_roll',     min: -0.22, max: 2.25, kp: 56,  kd: 5.4, maxTau: 56,  arm: 0.015, def: 0.10 },
  { name: 'sh_l_yaw',      min: -1.35, max: 1.35, kp: 42,  kd: 4.2, maxTau: 40,  arm: 0.012, def: -0.10 },
  { name: 'elbow_l',       min: 0.00,  max: 2.45, kp: 48,  kd: 4.6, maxTau: 48,  arm: 0.012, def: 0.24 },
  { name: 'forearm_l_tw',  min: -1.45, max: 1.45, kp: 22,  kd: 2.4, maxTau: 18,  arm: 0.012, def: -0.18 },
  { name: 'wrist_l_pitch', min: -1.15, max: 1.15, kp: 18,  kd: 2.0, maxTau: 15,  arm: 0.010, def: 0.04 },
  { name: 'wrist_l_roll',  min: -0.55, max: 0.42, kp: 16,  kd: 1.8, maxTau: 13,  arm: 0.010, def: 0.00 },
  // 32..40: Right arm (exact bilateral mirror)
  { name: 'clav_r_elev',   min: -0.18, max: 0.42, kp: 68,  kd: 6.5, maxTau: 55,  arm: 0.014, def: 0.00 },
  { name: 'clav_r_protr',  min: -0.28, max: 0.34, kp: 62,  kd: 6.0, maxTau: 50,  arm: 0.014, def: 0.02 },
  { name: 'sh_r_pitch',    min: -1.30, max: 2.85, kp: 62,  kd: 5.8, maxTau: 62,  arm: 0.015, def: 0.04 },
  { name: 'sh_r_roll',     min: -0.22, max: 2.25, kp: 56,  kd: 5.4, maxTau: 56,  arm: 0.015, def: 0.10 },
  { name: 'sh_r_yaw',      min: -1.35, max: 1.35, kp: 42,  kd: 4.2, maxTau: 40,  arm: 0.012, def: -0.10 },
  { name: 'elbow_r',       min: 0.00,  max: 2.45, kp: 48,  kd: 4.6, maxTau: 48,  arm: 0.012, def: 0.24 },
  { name: 'forearm_r_tw',  min: -1.45, max: 1.45, kp: 22,  kd: 2.4, maxTau: 18,  arm: 0.012, def: -0.18 },
  { name: 'wrist_r_pitch', min: -1.15, max: 1.15, kp: 18,  kd: 2.0, maxTau: 15,  arm: 0.010, def: 0.04 },
  { name: 'wrist_r_roll',  min: -0.55, max: 0.42, kp: 16,  kd: 1.8, maxTau: 13,  arm: 0.010, def: 0.00 },
]);

// --- 6D Spatial Algebra & 3x3 / 6x6 Matrix Helpers (Zero-Allocation Float64) ---

function makeSpatialInertia(mass, cx, cy, cz, ixx, iyy, izz) {
  const I = new Float64Array(36);
  if (mass <= 0) return I;
  const cx2 = cx * cx, cy2 = cy * cy, cz2 = cz * cz;
  I[0]  = ixx + mass * (cy2 + cz2);
  I[1]  = -mass * cx * cy;
  I[2]  = -mass * cx * cz;
  I[6]  = I[1];
  I[7]  = iyy + mass * (cx2 + cz2);
  I[8]  = -mass * cy * cz;
  I[12] = I[2];
  I[13] = I[8];
  I[14] = izz + mass * (cx2 + cy2);
  I[4]  = -mass * cz; I[5]  =  mass * cy;
  I[9]  =  mass * cz; I[11] = -mass * cx;
  I[15] = -mass * cy; I[16] =  mass * cx;
  I[19] =  mass * cz; I[20] = -mass * cy;
  I[24] = -mass * cz; I[26] =  mass * cx;
  I[30] =  mass * cy; I[31] = -mass * cx;
  I[21] = mass; I[28] = mass; I[35] = mass;
  return I;
}

function capsuleInertia(mass, length, radius) {
  const iTrans = mass * (length * length / 12 + radius * radius / 4);
  const iAxial = mass * (radius * radius * 0.5);
  return [iTrans, iAxial, iTrans];
}

function boxInertia(mass, sx, sy, sz) {
  return [
    mass * (sy * sy + sz * sz) / 12,
    mass * (sx * sx + sz * sz) / 12,
    mass * (sx * sx + sy * sy) / 12,
  ];
}

// Build exact 42-body (1 floating base + 41 revolute joints = 47 DOF) anthropometric biped model
// directly from Waterworld's real 206-bone skeleton coordinates & De Leva (1996) mass distribution.
const modelCache = new Map();
export function buildBipedTorqueModel({ sex = 'male', massKg = null } = {}) {
  const female = sex === 'female';
  const totalMass = massKg ?? (female ? 62.5 : 76.0);
  const cacheKey = `${female ? 'f' : 'm'}_${totalMass.toFixed(2)}`;
  if (modelCache.has(cacheKey)) return modelCache.get(cacheKey);

  const P = female ? CREW_REST_FEMALE_PLACES : CREW_REST_MALE_PLACES;
  const pelv = P[CREW_SLOT.pelvis];
  const sp1  = P[CREW_SLOT.spine_01];
  const sp2  = P[CREW_SLOT.spine_02];
  const neck = P[CREW_SLOT.neck_01];
  const head = P[CREW_SLOT.head];
  const clL  = P[CREW_SLOT.clavicle_l];
  const shL  = P[CREW_SLOT.upperarm_l];
  const elL  = P[CREW_SLOT.lowerarm_l];
  const haL  = P[CREW_SLOT.hand_l];
  const thL  = P[CREW_SLOT.thigh_l];
  const caL  = P[CREW_SLOT.calf_l];
  const foL  = P[CREW_SLOT.foot_l];
  const baL  = P[CREW_SLOT.ball_l];

  // Exact metric bone lengths from the canonical rest skeleton (bilaterally symmetrized for clean gait).
  const hipHalfX  = Math.abs(thL[0]);                                               // ~0.0965 m
  const hipDropY  = thL[1] - pelv[1];                                               // ~-0.0621 m
  const thighLen  = Math.hypot(thL[1] - caL[1], thL[2] - caL[2]);                   // ~0.386 m
  const shinLen   = Math.hypot(caL[1] - foL[1], caL[2] - foL[2]);                   // ~0.395 m
  const ankleH    = Math.max(0.085, foL[1]);                                        // ~0.125 m (M) / 0.100 m (F)
  const footFwd   = Math.max(0.11, baL[2] - foL[2]);                                // ~0.117 m ankle -> metatarsal ball
  const spineUpY  = sp1[1] - pelv[1];                                               // ~0.125 m
  const lumbarLen = Math.max(0.11, sp2[1] - sp1[1]);                                // ~0.135 m
  const thoraxLen = Math.max(0.22, neck[1] - sp2[1]);                               // ~0.257 m
  const torsoLen  = lumbarLen + thoraxLen;                                          // ~0.392 m
  const neckLen   = head[1] - neck[1];                                              // ~0.103 m
  const clavRootX = Math.max(0.045, Math.abs(clL[0]));                              // ~0.062 m
  const shHalfX   = Math.abs(shL[0]);                                               // ~0.179 m
  const clavLen   = Math.max(0.085, shHalfX - clavRootX);                           // ~0.117 m
  const clavUpY   = clL[1] - sp2[1];                                                // ~0.209 m above spine_02
  const clavBackZ = (clL[2] - sp2[2]) * 0.35;
  const upperArmL = Math.hypot(elL[0] - shL[0], elL[1] - shL[1], elL[2] - shL[2]);  // ~0.249 m
  const foreArmL  = Math.hypot(haL[0] - elL[0], haL[1] - elL[1], haL[2] - elL[2]);  // ~0.221 m
  const handLen   = female ? 0.165 : 0.185;
  const standPelvisY = ankleH + shinLen + thighLen - hipDropY;                      // ~0.968 m

  // De Leva (1996) anthropometric segment mass fractions (bone + muscle + flesh = 1.0000).
  const mPelvis   = totalMass * 0.1117;
  const mLumbar   = totalMass * 0.1120; // L1-L5 + abdominal core
  const mThorax   = totalMass * 0.2020; // T1-T12 + ribcage + lungs + scapulae
  const mClav     = totalMass * 0.0040; // per side (clavicle + deltoid cap)
  const mHead     = totalMass * 0.0694; // cervical spine + cranium + mandible
  const mThigh    = totalMass * 0.1416; // per side
  const mShin     = totalMass * 0.0433; // per side
  const mFoot     = totalMass * 0.0137; // per side (split 78% hindfoot / 22% articulated forefoot+toes)
  const mUpperArm = totalMass * 0.0271; // per side
  const mForeArm  = totalMass * 0.0162; // per side (ulna + radius)
  const mHand     = totalMass * 0.0060; // per side (carpals + metacarpals + phalanges)
  const rawSum = mPelvis + mLumbar + mThorax + mHead
    + 2 * (mClav + mThigh + mShin + mFoot + mUpperArm + mForeArm + mHand);
  const ms = totalMass / rawSum;

  const bodies = new Array(BIPED_NUM_BODIES);
  const addBody = (idx, parent, offset, axis, jointIdx, mass, com, inertia, contacts = []) => {
    const m = mass * ms;
    const I = inertia ? inertia.map((v) => v * ms) : [0, 0, 0];
    bodies[idx] = {
      idx,
      parent,
      offset: Float64Array.from(offset),
      axis: axis ? Float64Array.from(axis) : null,
      jointIdx,
      mass: m,
      com: Float64Array.from(com),
      I6: makeSpatialInertia(m, com[0], com[1], com[2], I[0], I[1], I[2]),
      contacts,
    };
  };

  // Body 0: Floating-base Pelvis (6 DOF)
  addBody(0, -1, [0, 0, 0], null, -1, mPelvis, [0, 0, 0], boxInertia(mPelvis, 0.28, 0.16, 0.20), [
    { name: 'pelvis_l', local: [0.09, -0.02, 0], radius: 0.10, isFoot: false, side: 1 },
    { name: 'pelvis_r', local: [-0.09, -0.02, 0], radius: 0.10, isFoot: false, side: -1 },
  ]);

  // Bodies 1..3: Lumbar Spine (L1-L5: pitch -> roll -> yaw)
  addBody(1, 0, [0, spineUpY, 0], [1, 0, 0], BIPED_J.LUMBAR_PITCH, 0, [0, 0, 0], null);
  addBody(2, 1, [0, 0, 0], [0, 0, -1], BIPED_J.LUMBAR_ROLL, 0, [0, 0, 0], null);
  addBody(3, 2, [0, 0, 0], [0, 1, 0], BIPED_J.LUMBAR_YAW, mLumbar, [0, lumbarLen * 0.50, 0], boxInertia(mLumbar, 0.28, lumbarLen, 0.21));

  // Bodies 4..6: Thoracic Ribcage (T1-T12: pitch -> roll -> yaw)
  addBody(4, 3, [0, lumbarLen, 0], [1, 0, 0], BIPED_J.THORAX_PITCH, 0, [0, 0, 0], null);
  addBody(5, 4, [0, 0, 0], [0, 0, -1], BIPED_J.THORAX_ROLL, 0, [0, 0, 0], null);
  addBody(6, 5, [0, 0, 0], [0, 1, 0], BIPED_J.THORAX_YAW, mThorax, [0, thoraxLen * 0.52, 0], boxInertia(mThorax, 0.34, thoraxLen, 0.23), [
    { name: 'chest_f', local: [0, thoraxLen * 0.55, 0.09], radius: 0.125, isFoot: false, side: 0 },
    { name: 'chest_b', local: [0, thoraxLen * 0.55, -0.09], radius: 0.125, isFoot: false, side: 0 },
    { name: 'sh_col_l', local: [shHalfX * 0.88, clavUpY, 0], radius: 0.085, isFoot: false, side: 1 },
    { name: 'sh_col_r', local: [-shHalfX * 0.88, clavUpY, 0], radius: 0.085, isFoot: false, side: -1 },
  ]);

  // Bodies 7..9: 3-DOF Cervical Spine & Skull (pitch -> roll -> yaw)
  addBody(7, 6, [0, thoraxLen, 0], [1, 0, 0], BIPED_J.NECK_PITCH, 0, [0, 0, 0], null);
  addBody(8, 7, [0, 0, 0], [0, 0, -1], BIPED_J.NECK_ROLL, 0, [0, 0, 0], null);
  const headI = [mHead * 0.012, mHead * 0.010, mHead * 0.012];
  addBody(9, 8, [0, 0, 0], [0, 1, 0], BIPED_J.NECK_YAW, mHead, [0, neckLen + 0.06, 0.01], headI, [
    { name: 'head', local: [0, neckLen + 0.07, 0.01], radius: 0.105, isFoot: false, side: 0 },
  ]);

  // Anatomical boot-sole contact pads (true human plantar biomechanics!):
  //   - Main foot body (tarsals + metatarsals) carries medial/lateral HEEL + medial/lateral METATARSAL BALL pads
  //     for full solid plantar stance stability;
  //   - Articulated MTP toe body (body 16/23, hinged AT the metatarsal heads!) carries the distal toe-box pads
  //     so toes bend naturally during heel-rise push-off and catch obstacles without collapsing mid-stance support!
  const makeHeelContacts = (s) => {
    const soleY = -ankleH + 0.020;
    return [
      { name: s > 0 ? 'heel_l_in'  : 'heel_r_in',  local: [-0.028 * s, soleY, -0.055], radius: 0.020, isFoot: true, side: s, isHeel: true },
      { name: s > 0 ? 'heel_l_out' : 'heel_r_out', local: [ 0.032 * s, soleY, -0.055], radius: 0.020, isFoot: true, side: s, isHeel: true },
      { name: s > 0 ? 'ball_l_in'  : 'ball_r_in',  local: [-0.034 * s, soleY, footFwd + 0.018], radius: 0.020, isFoot: true, side: s, isHeel: false },
      { name: s > 0 ? 'ball_l_out' : 'ball_r_out', local: [ 0.038 * s, soleY, footFwd + 0.008], radius: 0.020, isFoot: true, side: s, isHeel: false },
    ];
  };
  const toeOffY = -ankleH + 0.032;
  const toeOffZ = footFwd + 0.016;
  const makeToeContacts = (s) => [
    { name: s > 0 ? 'toe_l_in'  : 'toe_r_in',  local: [-0.022 * s, -0.012, 0.044], radius: 0.020, isFoot: true, isToe: true, side: s, isHeel: false },
    { name: s > 0 ? 'toe_l_out' : 'toe_r_out', local: [ 0.024 * s, -0.012, 0.038], radius: 0.020, isFoot: true, isToe: true, side: s, isHeel: false },
  ];

  // Bodies 10..16: Left Leg (3-DOF hip -> knee -> 2-DOF ankle -> MTP toe-break)
  addBody(10, 0,  [hipHalfX, hipDropY, 0], [-1, 0, 0], BIPED_J.HIP_L_PITCH, 0, [0, 0, 0], null);
  addBody(11, 10, [0, 0, 0], [0, 0, 1], BIPED_J.HIP_L_ROLL, 0, [0, 0, 0], null);
  addBody(12, 11, [0, 0, 0], [0, 1, 0], BIPED_J.HIP_L_YAW, mThigh, [0, -thighLen * 0.433, 0], capsuleInertia(mThigh, thighLen, 0.082), [
    { name: 'knee_l', local: [0, -thighLen, 0.02], radius: 0.065, isFoot: false, side: 1 },
  ]);
  addBody(13, 12, [0, -thighLen, 0], [1, 0, 0], BIPED_J.KNEE_L, mShin, [0, -shinLen * 0.433, 0], capsuleInertia(mShin, shinLen, 0.056), [
    { name: 'shin_l_mid', local: [0, -shinLen * 0.52, 0.030], radius: 0.048, isFoot: false, side: 1 },
    { name: 'shin_l_low', local: [0, -shinLen * 0.92, 0.028], radius: 0.042, isFoot: false, side: 1 },
  ]);
  addBody(14, 13, [0, -shinLen, 0], [-1, 0, 0], BIPED_J.ANKLE_L_PITCH, 0, [0, 0, 0], null);
  addBody(15, 14, [0, 0, 0], [0, 0, 1], BIPED_J.ANKLE_L_ROLL, mFoot * 0.78, [0, -ankleH * 0.55, footFwd * 0.25], boxInertia(mFoot * 0.78, 0.095, 0.065, 0.18), makeHeelContacts(1));
  addBody(16, 15, [0, toeOffY, toeOffZ], [-1, 0, 0], BIPED_J.TOE_L_PITCH, mFoot * 0.22, [0, -0.008, 0.032], boxInertia(mFoot * 0.22, 0.090, 0.028, 0.075), makeToeContacts(1));

  // Bodies 17..23: Right Leg (strict bilateral mirror!)
  addBody(17, 0,  [-hipHalfX, hipDropY, 0], [-1, 0, 0], BIPED_J.HIP_R_PITCH, 0, [0, 0, 0], null);
  addBody(18, 17, [0, 0, 0], [0, 0, -1], BIPED_J.HIP_R_ROLL, 0, [0, 0, 0], null);
  addBody(19, 18, [0, 0, 0], [0, -1, 0], BIPED_J.HIP_R_YAW, mThigh, [0, -thighLen * 0.433, 0], capsuleInertia(mThigh, thighLen, 0.082), [
    { name: 'knee_r', local: [0, -thighLen, 0.02], radius: 0.065, isFoot: false, side: -1 },
  ]);
  addBody(20, 19, [0, -thighLen, 0], [1, 0, 0], BIPED_J.KNEE_R, mShin, [0, -shinLen * 0.433, 0], capsuleInertia(mShin, shinLen, 0.056), [
    { name: 'shin_r_mid', local: [0, -shinLen * 0.52, 0.030], radius: 0.048, isFoot: false, side: -1 },
    { name: 'shin_r_low', local: [0, -shinLen * 0.92, 0.028], radius: 0.042, isFoot: false, side: -1 },
  ]);
  addBody(21, 20, [0, -shinLen, 0], [-1, 0, 0], BIPED_J.ANKLE_R_PITCH, 0, [0, 0, 0], null);
  addBody(22, 21, [0, 0, 0], [0, 0, -1], BIPED_J.ANKLE_R_ROLL, mFoot * 0.78, [0, -ankleH * 0.55, footFwd * 0.25], boxInertia(mFoot * 0.78, 0.095, 0.065, 0.18), makeHeelContacts(-1));
  addBody(23, 22, [0, toeOffY, toeOffZ], [-1, 0, 0], BIPED_J.TOE_R_PITCH, mFoot * 0.22, [0, -0.008, 0.032], boxInertia(mFoot * 0.22, 0.090, 0.028, 0.075), makeToeContacts(-1));

  // Bodies 24..32: Left Arm (clavicle 2 -> shoulder 3 -> elbow -> forearm pronation -> wrist 2)
  addBody(24, 6,  [clavRootX, clavUpY, clavBackZ], [0, 0, 1], BIPED_J.CLAVICLE_L_ELEV, 0, [0, 0, 0], null);
  addBody(25, 24, [0, 0, 0], [0, -1, 0], BIPED_J.CLAVICLE_L_PROTRACT, mClav, [clavLen * 0.5, 0, 0], boxInertia(mClav, clavLen, 0.04, 0.04));
  addBody(26, 25, [clavLen, 0, 0], [-1, 0, 0], BIPED_J.SHOULDER_L_PITCH, 0, [0, 0, 0], null);
  addBody(27, 26, [0, 0, 0], [0, 0, 1], BIPED_J.SHOULDER_L_ROLL, 0, [0, 0, 0], null);
  addBody(28, 27, [0, 0, 0], [0, 1, 0], BIPED_J.SHOULDER_L_YAW, mUpperArm, [0, -upperArmL * 0.44, 0], capsuleInertia(mUpperArm, upperArmL, 0.048), [
    { name: 'elbow_l', local: [0, -upperArmL, 0], radius: 0.045, isFoot: false, side: 1 },
  ]);
  addBody(29, 28, [0, -upperArmL, 0], [-1, 0, 0], BIPED_J.ELBOW_L, mForeArm * 0.45, [0, -foreArmL * 0.30, 0], capsuleInertia(mForeArm * 0.45, foreArmL * 0.55, 0.040));
  addBody(30, 29, [0, 0, 0], [0, 1, 0], BIPED_J.FOREARM_L_TWIST, mForeArm * 0.55, [0, -foreArmL * 0.72, 0], capsuleInertia(mForeArm * 0.55, foreArmL * 0.55, 0.036));
  addBody(31, 30, [0, -foreArmL, 0], [0, 0, -1], BIPED_J.WRIST_L_PITCH, 0, [0, 0, 0], null);
  addBody(32, 31, [0, 0, 0], [-1, 0, 0], BIPED_J.WRIST_L_ROLL, mHand, [0, -handLen * 0.48, 0], boxInertia(mHand, 0.035, handLen, 0.085), [
    { name: 'palm_l', local: [0, -handLen * 0.50, 0], radius: 0.040, isFoot: false, side: 1 },
    { name: 'fingers_l', local: [0, -handLen * 0.95, 0], radius: 0.026, isFoot: false, side: 1 },
  ]);

  // Bodies 33..41: Right Arm (strict bilateral mirror!)
  addBody(33, 6,  [-clavRootX, clavUpY, clavBackZ], [0, 0, -1], BIPED_J.CLAVICLE_R_ELEV, 0, [0, 0, 0], null);
  addBody(34, 33, [0, 0, 0], [0, 1, 0], BIPED_J.CLAVICLE_R_PROTRACT, mClav, [-clavLen * 0.5, 0, 0], boxInertia(mClav, clavLen, 0.04, 0.04));
  addBody(35, 34, [-clavLen, 0, 0], [-1, 0, 0], BIPED_J.SHOULDER_R_PITCH, 0, [0, 0, 0], null);
  addBody(36, 35, [0, 0, 0], [0, 0, -1], BIPED_J.SHOULDER_R_ROLL, 0, [0, 0, 0], null);
  addBody(37, 36, [0, 0, 0], [0, -1, 0], BIPED_J.SHOULDER_R_YAW, mUpperArm, [0, -upperArmL * 0.44, 0], capsuleInertia(mUpperArm, upperArmL, 0.048), [
    { name: 'elbow_r', local: [0, -upperArmL, 0], radius: 0.045, isFoot: false, side: -1 },
  ]);
  addBody(38, 37, [0, -upperArmL, 0], [-1, 0, 0], BIPED_J.ELBOW_R, mForeArm * 0.45, [0, -foreArmL * 0.30, 0], capsuleInertia(mForeArm * 0.45, foreArmL * 0.55, 0.040));
  addBody(39, 38, [0, 0, 0], [0, -1, 0], BIPED_J.FOREARM_R_TWIST, mForeArm * 0.55, [0, -foreArmL * 0.72, 0], capsuleInertia(mForeArm * 0.55, foreArmL * 0.55, 0.036));
  addBody(40, 39, [0, -foreArmL, 0], [0, 0, 1], BIPED_J.WRIST_R_PITCH, 0, [0, 0, 0], null);
  addBody(41, 40, [0, 0, 0], [-1, 0, 0], BIPED_J.WRIST_R_ROLL, mHand, [0, -handLen * 0.48, 0], boxInertia(mHand, 0.035, handLen, 0.085), [
    { name: 'palm_r', local: [0, -handLen * 0.50, 0], radius: 0.040, isFoot: false, side: -1 },
    { name: 'fingers_r', local: [0, -handLen * 0.95, 0], radius: 0.026, isFoot: false, side: -1 },
  ]);

  // Build flat contact table for zero-alloc fast inner loop
  const contacts = [];
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    for (const c of bodies[i].contacts) {
      const isBrace = c.name === 'palm_l' || c.name === 'palm_r' || c.name === 'elbow_l' || c.name === 'elbow_r'
        || c.name === 'knee_l' || c.name === 'knee_r'
        || c.name === 'shin_l_mid' || c.name === 'shin_l_low' || c.name === 'shin_r_mid' || c.name === 'shin_r_low';
      contacts.push({ ...c, isBrace, bodyIdx: i, lx: c.local[0], ly: c.local[1], lz: c.local[2] });
    }
  }

  const model = Object.freeze({
    sex: female ? 'female' : 'male',
    totalMass,
    standPelvisY,
    hipHalfX,
    hipDropY,
    thighLen,
    shinLen,
    ankleH,
    footFwd,
    spineUpY,
    lumbarLen,
    thoraxLen,
    torsoLen,
    neckLen,
    clavRootX,
    clavLen,
    clavUpY,
    shHalfX,
    upperArmL,
    foreArmL,
    handLen,
    bodies: Object.freeze(bodies),
    contacts: Object.freeze(contacts),
    specs: BIPED_JOINT_SPECS,
  });
  modelCache.set(cacheKey, model);
  return model;
}

/**
 * Create a mutable floating-base 47-DOF articulated humanoid simulation state + pre-allocated ABA workspace.
 */
export function createBipedTorqueState(model, { x = 0, y = null, z = 0, yaw = 0 } = {}) {
  const N = BIPED_NUM_BODIES;
  const st = {
    model,
    pos: new Float64Array(3),
    quat: new Float64Array(4),
    v0: new Float64Array(6),
    q: new Float64Array(BIPED_NUM_JOINTS),
    qd: new Float64Array(BIPED_NUM_JOINTS),
    qdd: new Float64Array(BIPED_NUM_JOINTS),
    tau: new Float64Array(BIPED_NUM_JOINTS),
    R_w: new Float64Array(N * 9),
    p_w: new Float64Array(N * 3),
    v: new Float64Array(N * 6),
    a: new Float64Array(N * 6),
    R_ip: new Float64Array(N * 9),
    c_bias: new Float64Array(N * 6),
    f_ext: new Float64Array(N * 6),
    IA: new Float64Array(N * 36),
    pA: new Float64Array(N * 6),
    U: new Float64Array(N * 6),
    D: new Float64Array(N),
    u: new Float64Array(N),
    Ia_tmp: new Float64Array(36),
    pa_tmp: new Float64Array(6),
    contactStuck: new Uint8Array(model.contacts.length),
    contactAnchor: new Float64Array(model.contacts.length * 3),
    // Optional real carried-object payload masses (kg) attached to left hand, right hand, or thorax/yoke
    payloadMassL: 0,
    payloadMassR: 0,
    payloadMassThorax: 0,
    // Live physical diagnostics
    footForceL: 0,
    footForceR: 0,
    footContactL: false,
    footContactR: false,
    palmContactL: false,
    palmContactR: false,
    nonFootContactForce: 0,
    headHeight: 0,
    comWorld: new Float64Array(3),
    comVelWorld: new Float64Array(3),
    footPosL: new Float64Array(3),
    footPosR: new Float64Array(3),
    handPosL: new Float64Array(3),
    handPosR: new Float64Array(3),
    gaitPhase: 0,
    time: 0,
    fallen: false,
    fallTime: 0,
    energyUsedJ: 0,
    prevAct: new Float32Array(BIPED_NUM_JOINTS),
  };
  resetBipedTorqueState(st, { x, y, z, yaw });
  return st;
}

export function setBipedPayload(st, { leftKg = null, rightKg = null, thoraxKg = null } = {}) {
  if (!st) return;
  if (leftKg != null) st.payloadMassL = Math.max(0, Math.min(45, Number(leftKg) || 0));
  if (rightKg != null) st.payloadMassR = Math.max(0, Math.min(45, Number(rightKg) || 0));
  if (thoraxKg != null) st.payloadMassThorax = Math.max(0, Math.min(60, Number(thoraxKg) || 0));
}

export function resetBipedTorqueState(st, {
  x = 0, y = null, z = 0, yaw = 0,
  pitch = 0, roll = 0,
  vx = 0, vy = 0, vz = 0,
  qInit = null,
  gaitPhase = 0,
  groundY = 0,
} = {}) {
  const m = st.model;
  // Copy qInit defensively in case caller passes st.q itself!
  const qCopy = qInit ? Float64Array.from(qInit) : null;
  st.q.fill(0);
  st.qd.fill(0);
  st.qdd.fill(0);
  st.tau.fill(0);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    st.q[j] = qCopy ? qCopy[j] : m.specs[j].def;
  }
  const hipBend = st.q[BIPED_J.HIP_L_PITCH];
  const kneeBend = st.q[BIPED_J.KNEE_L];
  const legVert = m.thighLen * Math.cos(hipBend) + m.shinLen * Math.cos(kneeBend - hipBend) + m.ankleH;
  const defaultY = groundY + legVert - m.hipDropY + 0.004;

  st.pos[0] = x;
  st.pos[1] = y != null ? y : defaultY;
  st.pos[2] = z;

  const cy = Math.cos(yaw * 0.5), sy = Math.sin(yaw * 0.5);
  const cp = Math.cos(pitch * 0.5), sp = Math.sin(pitch * 0.5);
  const cr = Math.cos(roll * 0.5), sr = Math.sin(roll * 0.5);
  const qx = cy * sp * cr + sy * cp * sr;
  const qy = sy * cp * cr - cy * sp * sr;
  const qz = cy * cp * sr - sy * sp * cr;
  const qw = cy * cp * cr + sy * sp * sr;
  const qn = Math.hypot(qx, qy, qz, qw) || 1;
  st.quat[0] = qx / qn; st.quat[1] = qy / qn; st.quat[2] = qz / qn; st.quat[3] = qw / qn;

  quatToMat3(st.quat, st.R_w, 0);
  st.v0[0] = 0; st.v0[1] = 0; st.v0[2] = 0;
  st.v0[3] = st.R_w[0] * vx + st.R_w[3] * vy + st.R_w[6] * vz;
  st.v0[4] = st.R_w[1] * vx + st.R_w[4] * vy + st.R_w[7] * vz;
  st.v0[5] = st.R_w[2] * vx + st.R_w[5] * vy + st.R_w[8] * vz;

  st.contactStuck.fill(0);
  st.contactAnchor.fill(0);
  st.footForceL = 0; st.footForceR = 0;
  st.footContactL = false; st.footContactR = false;
  st.nonFootContactForce = 0;
  st.gaitPhase = gaitPhase;
  st.time = 0;
  st.fallen = false;
  st.fallTime = 0;
  st.energyUsedJ = 0;
  st.prevAct.fill(0);
  updateBipedKinematics(st);
  if (y == null) {
    const minSoleY = Math.min(st.footPosL[1], st.footPosR[1]);
    st.pos[1] += (groundY + 0.002) - minSoleY;
    updateBipedKinematics(st);
  }
  return st;
}

function quatToMat3(q, out, off) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  out[off + 0] = 1 - 2 * (yy + zz); out[off + 1] = 2 * (xy - wz);     out[off + 2] = 2 * (xz + wy);
  out[off + 3] = 2 * (xy + wz);     out[off + 4] = 1 - 2 * (xx + zz); out[off + 5] = 2 * (yz - wx);
  out[off + 6] = 2 * (xz - wy);     out[off + 7] = 2 * (yz + wx);     out[off + 8] = 1 - 2 * (xx + yy);
}

function axisAngleToR_ip(ax, ay, az, angle, out, off) {
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  out[off + 0] = t * ax * ax + c;      out[off + 1] = t * ax * ay + s * az; out[off + 2] = t * ax * az - s * ay;
  out[off + 3] = t * ax * ay - s * az; out[off + 4] = t * ay * ay + c;      out[off + 5] = t * ay * az + s * ax;
  out[off + 6] = t * ax * az + s * ay; out[off + 7] = t * ay * az - s * ax; out[off + 8] = t * az * az + c;
}

const cholL = new Float64Array(36);
const cholY = new Float64Array(6);
function solveSPD6(A, b, xOut) {
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i * 6 + j];
      for (let k = 0; k < j; k++) sum -= cholL[i * 6 + k] * cholL[j * 6 + k];
      if (i === j) cholL[i * 6 + j] = Math.sqrt(Math.max(sum, 1e-12));
      else cholL[i * 6 + j] = sum / cholL[j * 6 + j];
    }
  }
  for (let i = 0; i < 6; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= cholL[i * 6 + k] * cholY[k];
    cholY[i] = sum / cholL[i * 6 + i];
  }
  for (let i = 5; i >= 0; i--) {
    let sum = cholY[i];
    for (let k = i + 1; k < 6; k++) sum -= cholL[k * 6 + i] * xOut[k];
    xOut[i] = sum / cholL[i * 6 + i];
  }
}

// Propagate kinematics (world poses, velocities, CoM, foot/hand positions) for all 42 rigid bodies.
export function updateBipedKinematics(st) {
  const m = st.model;
  const bodies = m.bodies;
  const R_w = st.R_w, p_w = st.p_w, v = st.v, R_ip = st.R_ip, c_bias = st.c_bias;

  quatToMat3(st.quat, R_w, 0);
  p_w[0] = st.pos[0]; p_w[1] = st.pos[1]; p_w[2] = st.pos[2];
  for (let k = 0; k < 6; k++) v[k] = st.v0[k];

  for (let i = 1; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    const p = b.parent;
    const jIdx = b.jointIdx;
    const qj = st.q[jIdx], qdj = st.qd[jIdx];
    const ax = b.axis[0], ay = b.axis[1], az = b.axis[2];
    const rOff = i * 9, pROff = p * 9;
    axisAngleToR_ip(ax, ay, az, qj, R_ip, rOff);

    const rp0 = R_w[pROff + 0], rp1 = R_w[pROff + 1], rp2 = R_w[pROff + 2];
    const rp3 = R_w[pROff + 3], rp4 = R_w[pROff + 4], rp5 = R_w[pROff + 5];
    const rp6 = R_w[pROff + 6], rp7 = R_w[pROff + 7], rp8 = R_w[pROff + 8];
    const e0 = R_ip[rOff + 0], e1 = R_ip[rOff + 1], e2 = R_ip[rOff + 2];
    const e3 = R_ip[rOff + 3], e4 = R_ip[rOff + 4], e5 = R_ip[rOff + 5];
    const e6 = R_ip[rOff + 6], e7 = R_ip[rOff + 7], e8 = R_ip[rOff + 8];

    R_w[rOff + 0] = rp0 * e0 + rp1 * e1 + rp2 * e2;
    R_w[rOff + 1] = rp0 * e3 + rp1 * e4 + rp2 * e5;
    R_w[rOff + 2] = rp0 * e6 + rp1 * e7 + rp2 * e8;
    R_w[rOff + 3] = rp3 * e0 + rp4 * e1 + rp5 * e2;
    R_w[rOff + 4] = rp3 * e3 + rp4 * e4 + rp5 * e5;
    R_w[rOff + 5] = rp3 * e6 + rp4 * e7 + rp5 * e8;
    R_w[rOff + 6] = rp6 * e0 + rp7 * e1 + rp8 * e2;
    R_w[rOff + 7] = rp6 * e3 + rp7 * e4 + rp8 * e5;
    R_w[rOff + 8] = rp6 * e6 + rp7 * e7 + rp8 * e8;

    const ox = b.offset[0], oy = b.offset[1], oz = b.offset[2];
    const pPOff = p * 3, cPOff = i * 3;
    p_w[cPOff + 0] = p_w[pPOff + 0] + rp0 * ox + rp1 * oy + rp2 * oz;
    p_w[cPOff + 1] = p_w[pPOff + 1] + rp3 * ox + rp4 * oy + rp5 * oz;
    p_w[cPOff + 2] = p_w[pPOff + 2] + rp6 * ox + rp7 * oy + rp8 * oz;

    const pvOff = p * 6, cvOff = i * 6;
    const pwx = v[pvOff + 0], pwy = v[pvOff + 1], pwz = v[pvOff + 2];
    const pvx = v[pvOff + 3], pvy = v[pvOff + 4], pvz = v[pvOff + 5];
    const slx = pvx + (pwy * oz - pwz * oy);
    const sly = pvy + (pwz * ox - pwx * oz);
    const slz = pvz + (pwx * oy - pwy * ox);

    const cwx = e0 * pwx + e1 * pwy + e2 * pwz + ax * qdj;
    const cwy = e3 * pwx + e4 * pwy + e5 * pwz + ay * qdj;
    const cwz = e6 * pwx + e7 * pwy + e8 * pwz + az * qdj;
    const cvx = e0 * slx + e1 * sly + e2 * slz;
    const cvy = e3 * slx + e4 * sly + e5 * slz;
    const cvz = e6 * slx + e7 * sly + e8 * slz;

    v[cvOff + 0] = cwx; v[cvOff + 1] = cwy; v[cvOff + 2] = cwz;
    v[cvOff + 3] = cvx; v[cvOff + 4] = cvy; v[cvOff + 5] = cvz;

    const jwx = ax * qdj, jwy = ay * qdj, jwz = az * qdj;
    c_bias[cvOff + 0] = cwy * jwz - cwz * jwy;
    c_bias[cvOff + 1] = cwz * jwx - cwx * jwz;
    c_bias[cvOff + 2] = cwx * jwy - cwy * jwx;
    c_bias[cvOff + 3] = cvy * jwz - cvz * jwy;
    c_bias[cvOff + 4] = cvz * jwx - cvx * jwz;
    c_bias[cvOff + 5] = cvx * jwy - cvy * jwx;
  }

  let cx = 0, cy = 0, cz = 0, cvx = 0, cvy = 0, cvz = 0;
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    if (b.mass <= 0) continue;
    const ro = i * 9, po = i * 3, vo = i * 6;
    const lcx = b.com[0], lcy = b.com[1], lcz = b.com[2];
    const wx = p_w[po + 0] + R_w[ro + 0] * lcx + R_w[ro + 1] * lcy + R_w[ro + 2] * lcz;
    const wy = p_w[po + 1] + R_w[ro + 3] * lcx + R_w[ro + 4] * lcy + R_w[ro + 5] * lcz;
    const wz = p_w[po + 2] + R_w[ro + 6] * lcx + R_w[ro + 7] * lcy + R_w[ro + 8] * lcz;
    cx += b.mass * wx; cy += b.mass * wy; cz += b.mass * wz;
    const blx = v[vo + 3] + (v[vo + 1] * lcz - v[vo + 2] * lcy);
    const bly = v[vo + 4] + (v[vo + 2] * lcx - v[vo + 0] * lcz);
    const blz = v[vo + 5] + (v[vo + 0] * lcy - v[vo + 1] * lcx);
    cvx += b.mass * (R_w[ro + 0] * blx + R_w[ro + 1] * bly + R_w[ro + 2] * blz);
    cvy += b.mass * (R_w[ro + 3] * blx + R_w[ro + 4] * bly + R_w[ro + 5] * blz);
    cvz += b.mass * (R_w[ro + 6] * blx + R_w[ro + 7] * bly + R_w[ro + 8] * blz);
  }
  const invM = 1 / m.totalMass;
  st.comWorld[0] = cx * invM; st.comWorld[1] = cy * invM; st.comWorld[2] = cz * invM;
  st.comVelWorld[0] = cvx * invM; st.comVelWorld[1] = cvy * invM; st.comVelWorld[2] = cvz * invM;

  // Record head crown, foot sole centers, and hand palm centers
  const headR = BIPED_BODY.HEAD * 9, headP = BIPED_BODY.HEAD * 3, hy = m.neckLen + 0.08;
  st.headHeight = p_w[headP + 1] + R_w[headR + 4] * hy;
  for (const [bIdx, out] of [[BIPED_BODY.FOOT_L, st.footPosL], [BIPED_BODY.FOOT_R, st.footPosR]]) {
    const ro = bIdx * 9, po = bIdx * 3, fy = -m.ankleH, fz = m.footFwd * 0.35;
    out[0] = p_w[po + 0] + R_w[ro + 1] * fy + R_w[ro + 2] * fz;
    out[1] = p_w[po + 1] + R_w[ro + 4] * fy + R_w[ro + 5] * fz;
    out[2] = p_w[po + 2] + R_w[ro + 7] * fy + R_w[ro + 8] * fz;
  }
  for (const [bIdx, out] of [[BIPED_BODY.HAND_L, st.handPosL], [BIPED_BODY.HAND_R, st.handPosR]]) {
    const ro = bIdx * 9, po = bIdx * 3, hy2 = -m.handLen * 0.55;
    out[0] = p_w[po + 0] + R_w[ro + 1] * hy2;
    out[1] = p_w[po + 1] + R_w[ro + 4] * hy2;
    out[2] = p_w[po + 2] + R_w[ro + 7] * hy2;
  }
}

// Compute exact world-space linear & angular momentum about CoM (for 0g conservation verification).
export function computeBipedMomentum(st) {
  const m = st.model;
  const bodies = m.bodies;
  const R_w = st.R_w, p_w = st.p_w, v = st.v;
  const comX = st.comWorld[0], comY = st.comWorld[1], comZ = st.comWorld[2];
  let px = 0, py = 0, pz = 0;
  let Lx = 0, Ly = 0, Lz = 0;
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    if (b.mass <= 0) continue;
    const ro = i * 9, po = i * 3, vo = i * 6;
    const I6 = b.I6;
    let hax = 0, hay = 0, haz = 0, hlx = 0, hly = 0, hlz = 0;
    for (let k = 0; k < 6; k++) {
      const vk = v[vo + k];
      hax += I6[0 * 6 + k] * vk;
      hay += I6[1 * 6 + k] * vk;
      haz += I6[2 * 6 + k] * vk;
      hlx += I6[3 * 6 + k] * vk;
      hly += I6[4 * 6 + k] * vk;
      hlz += I6[5 * 6 + k] * vk;
    }
    const r0 = R_w[ro + 0], r1 = R_w[ro + 1], r2 = R_w[ro + 2];
    const r3 = R_w[ro + 3], r4 = R_w[ro + 4], r5 = R_w[ro + 5];
    const r6 = R_w[ro + 6], r7 = R_w[ro + 7], r8 = R_w[ro + 8];
    const wlx = r0 * hlx + r1 * hly + r2 * hlz;
    const wly = r3 * hlx + r4 * hly + r5 * hlz;
    const wlz = r6 * hlx + r7 * hly + r8 * hlz;
    const wax = r0 * hax + r1 * hay + r2 * haz;
    const way = r3 * hax + r4 * hay + r5 * haz;
    const waz = r6 * hax + r7 * hay + r8 * haz;
    px += wlx; py += wly; pz += wlz;
    const rx = p_w[po + 0] - comX, ry = p_w[po + 1] - comY, rz = p_w[po + 2] - comZ;
    Lx += wax + (ry * wlz - rz * wly);
    Ly += way + (rz * wlx - rx * wlz);
    Lz += waz + (rx * wly - ry * wlx);
  }
  return { linear: [px, py, pz], angular: [Lx, Ly, Lz] };
}

const DEFAULT_GRAV = [0, -WORLD_GRAVITY_MPS2, 0];
const DEFAULT_SURF = { y: 0, nx: 0, ny: 1, nz: 0, mu: COBBLE_FRICTION };

function addWorldForceToBody(R_w, f_ext, bi, fwx, fwy, fwz, lx, ly, lz) {
  const ro = bi * 9, fo = bi * 6;
  const fbx = R_w[ro + 0] * fwx + R_w[ro + 3] * fwy + R_w[ro + 6] * fwz;
  const fby = R_w[ro + 1] * fwx + R_w[ro + 4] * fwy + R_w[ro + 7] * fwz;
  const fbz = R_w[ro + 2] * fwx + R_w[ro + 5] * fwy + R_w[ro + 8] * fwz;
  f_ext[fo + 0] += ly * fbz - lz * fby;
  f_ext[fo + 1] += lz * fbx - lx * fbz;
  f_ext[fo + 2] += lx * fby - ly * fbx;
  f_ext[fo + 3] += fbx;
  f_ext[fo + 4] += fby;
  f_ext[fo + 5] += fbz;
}

export function stepBipedTorqueSubstep(st, targetQ, env = null) {
  const dt = env?.dt ?? BIPED_SUBSTEP_DT;
  const m = st.model;
  const bodies = m.bodies;
  const specs = m.specs;
  const grav = env?.gravity ?? DEFAULT_GRAV;
  const sampleSurface = env?.sampleSurface ?? null;
  const sampleObstacle = env?.sampleObstacle ?? null;
  const passive = Boolean(env?.passive) || targetQ == null;
  const R_w = st.R_w, p_w = st.p_w, v = st.v, a = st.a;
  const R_ip = st.R_ip, c_bias = st.c_bias, f_ext = st.f_ext;
  const IA = st.IA, pA = st.pA, U = st.U, D = st.D, u = st.u;
  const Ia_tmp = st.Ia_tmp, pa_tmp = st.pa_tmp;

  // 1. Update forward kinematics & spatial velocities (ABA Pass 1).
  updateBipedKinematics(st);

  // 2. Zero external wrenches and accumulate EXACT gravity + carried payloads + 3D contact wrenches.
  f_ext.fill(0);
  const gxW = grav[0], gyW = grav[1], gzW = grav[2];
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    if (b.mass <= 0) continue;
    const ro = i * 9, fo = i * 6;
    const gbx = R_w[ro + 0] * gxW + R_w[ro + 3] * gyW + R_w[ro + 6] * gzW;
    const gby = R_w[ro + 1] * gxW + R_w[ro + 4] * gyW + R_w[ro + 7] * gzW;
    const gbz = R_w[ro + 2] * gxW + R_w[ro + 5] * gyW + R_w[ro + 8] * gzW;
    const fx = b.mass * gbx, fy = b.mass * gby, fz = b.mass * gbz;
    f_ext[fo + 0] = b.com[1] * fz - b.com[2] * fy;
    f_ext[fo + 1] = b.com[2] * fx - b.com[0] * fz;
    f_ext[fo + 2] = b.com[0] * fy - b.com[1] * fx;
    f_ext[fo + 3] = fx;
    f_ext[fo + 4] = fy;
    f_ext[fo + 5] = fz;
  }

  // Real physical carried-object gravitational payloads (buckets, barrels, parcels, shoulder yokes!)
  if (st.payloadMassL > 0) {
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.HAND_L, st.payloadMassL * gxW, st.payloadMassL * gyW, st.payloadMassL * gzW, 0, -m.handLen * 0.55, 0);
  }
  if (st.payloadMassR > 0) {
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.HAND_R, st.payloadMassR * gxW, st.payloadMassR * gyW, st.payloadMassR * gzW, 0, -m.handLen * 0.55, 0);
  }
  if (st.payloadMassThorax > 0) {
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.THORAX, st.payloadMassThorax * gxW, st.payloadMassThorax * gyW, st.payloadMassThorax * gzW, 0, m.thoraxLen * 0.72, 0.04);
  }

  // Optional external push/blast/rigging forces (world N)
  if (env?.externalForcePelvis) {
    const ef = env.externalForcePelvis;
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.PELVIS, ef[0], ef[1], ef[2], 0, 0, 0);
  }
  if (env?.externalForceThorax) {
    const ef = env.externalForceThorax;
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.THORAX, ef[0], ef[1], ef[2], 0, m.thoraxLen * 0.55, 0);
  }
  if (env?.externalForceHandL) {
    const ef = env.externalForceHandL;
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.HAND_L, ef[0], ef[1], ef[2], 0, -m.handLen * 0.55, 0);
  }
  if (env?.externalForceHandR) {
    const ef = env.externalForceHandR;
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.HAND_R, ef[0], ef[1], ef[2], 0, -m.handLen * 0.55, 0);
  }

  // 3D Ground & Obstacle Contact Solver (stick-slip Coulomb friction cone + Hunt-Crossley normal force)
  let footFL = 0, footFR = 0, nonFootF = 0, palmFL = 0, palmFR = 0;
  const contacts = m.contacts;
  // Stiffness calibrated to each segment's effective inertia at 200 Hz (omega * dt < 0.5 -> zero bounce instability!):
  //   - Main foot heel+ball pads (8 total): kFootN = 12,500 N/m, cFootN = 640
  //   - Light distal articulated toe-box pads (0.23 kg): kToeN = 2,200 N/m, cToeN = 175
  const kFootN = 12500 * (m.totalMass / 76);
  const cFootN = 640 * (m.totalMass / 76);
  const kToeN  = 2200 * (m.totalMass / 76);
  const cToeN  = 175 * (m.totalMass / 76);
  const kFootT = 6800 * (m.totalMass / 76);
  const cFootT = 340 * (m.totalMass / 76);
  const kToeT  = 1400 * (m.totalMass / 76);
  const cToeT  = 95 * (m.totalMass / 76);
  const kBodyN = 9500 * (m.totalMass / 76);
  const cBodyN = 520 * (m.totalMass / 76);
  const cBodyT = 260 * (m.totalMass / 76);

  const recovering = Boolean(env?.recovering) && !passive;
  const recoverFeet = recovering && Boolean(env?.recoverFeet);
  const limp = passive || (st.fallen && !recovering);
  for (let ci = 0; ci < contacts.length; ci++) {
    const ct = contacts[ci];
    const bi = ct.bodyIdx;
    const segMass = Math.max(0.45, bodies[bi].mass);
    const ro = bi * 9, po = bi * 3, vo = bi * 6, fo = bi * 6;
    const r0 = R_w[ro + 0], r1 = R_w[ro + 1], r2 = R_w[ro + 2];
    const r3 = R_w[ro + 3], r4 = R_w[ro + 4], r5 = R_w[ro + 5];
    const r6 = R_w[ro + 6], r7 = R_w[ro + 7], r8 = R_w[ro + 8];
    const lx = ct.lx, ly = ct.ly, lz = ct.lz;

    const wx = p_w[po + 0] + r0 * lx + r1 * ly + r2 * lz;
    const wy = p_w[po + 1] + r3 * lx + r4 * ly + r5 * lz;
    const wz = p_w[po + 2] + r6 * lx + r7 * ly + r8 * lz;

    const vbx = v[vo + 3] + (v[vo + 1] * lz - v[vo + 2] * ly);
    const vby = v[vo + 4] + (v[vo + 2] * lx - v[vo + 0] * lz);
    const vbz = v[vo + 5] + (v[vo + 0] * ly - v[vo + 1] * lx);
    const vwx = r0 * vbx + r1 * vby + r2 * vbz;
    const vwy = r3 * vbx + r4 * vby + r5 * vbz;
    const vwz = r6 * vbx + r7 * vby + r8 * vbz;

    const surf = sampleSurface ? sampleSurface(wx, wz) : DEFAULT_SURF;
    const nx = surf.nx, ny = surf.ny, nz = surf.nz;
    const pen = (surf.y - (wy - ct.radius)) * ny;

    let fwx = 0, fwy = 0, fwz = 0;
    if (pen > 0) {
      const vn = vwx * nx + vwy * ny + vwz * nz;
      // Mass-scaled overdamped contact for limp ragdoll limbs; weight-bearing brace stiffness for active palms/knees
      // during torque-driven get-up recovery; full plantar stiffness for active standing/walking/pushing feet!
      const useStiffFoot = ct.isFoot && (!st.fallen || recoverFeet) && !passive;
      const useBrace = recovering && ct.isBrace;
      const kn = useStiffFoot ? (ct.isToe ? kToeN : kFootN) : (useBrace ? 4800 : (segMass * 480));
      const cn = useStiffFoot ? (ct.isToe ? cToeN : cFootN) : (useBrace ? 340 : (segMass * 52));
      const penEff = Math.min(pen, 0.085);
      const maxFn = useStiffFoot ? (ct.isToe ? 700 : 2600) : (useBrace ? 750 : (segMass * 60));
      const dampScale = Math.min(1.0, penEff / 0.008);
      const fn = Math.min(maxFn, Math.max(0, kn * penEff - cn * dampScale * vn));
      if (fn > 0) {
        const vtx = vwx - vn * nx;
        const vty = vwy - vn * ny;
        const vtz = vwz - vn * nz;
        const mu = useBrace ? Math.max(0.95, surf.mu ?? COBBLE_FRICTION) : (surf.mu ?? COBBLE_FRICTION);
        const maxFt = mu * fn;
        let ftx = 0, fty = 0, ftz = 0;

        if (useStiffFoot || useBrace) {
          const ao = ci * 3;
          const kt = useStiffFoot ? (ct.isToe ? kToeT : kFootT) : (2800 * (m.totalMass / 76));
          const ctD = useStiffFoot ? (ct.isToe ? cToeT : cFootT) : (180 * (m.totalMass / 76));
          if (!st.contactStuck[ci]) {
            st.contactStuck[ci] = 1;
            st.contactAnchor[ao + 0] = wx;
            st.contactAnchor[ao + 1] = wy;
            st.contactAnchor[ao + 2] = wz;
          }
          let dx = wx - st.contactAnchor[ao + 0];
          let dy = wy - st.contactAnchor[ao + 1];
          let dz = wz - st.contactAnchor[ao + 2];
          const dn = dx * nx + dy * ny + dz * nz;
          dx -= dn * nx; dy -= dn * ny; dz -= dn * nz;

          ftx = -kt * dx - ctD * vtx;
          fty = -kt * dy - ctD * vty;
          ftz = -kt * dz - ctD * vtz;
          const ftMag = Math.hypot(ftx, fty, ftz);
          if (ftMag > maxFt && ftMag > 1e-9) {
            const sc = maxFt / ftMag;
            ftx *= sc; fty *= sc; ftz *= sc;
            st.contactAnchor[ao + 0] = wx + (ftx / kt);
            st.contactAnchor[ao + 1] = wy + (fty / kt);
            st.contactAnchor[ao + 2] = wz + (ftz / kt);
          }
          if (ct.isFoot) { if (ct.side > 0) footFL += fn; else footFR += fn; }
          else {
            nonFootF += fn;
            if (bi === BIPED_BODY.HAND_L) palmFL += fn;
            else if (bi === BIPED_BODY.HAND_R) palmFR += fn;
          }
        } else {
          st.contactStuck[ci] = 0;
          const cT = segMass * 26;
          ftx = -cT * vtx; fty = -cT * vty; ftz = -cT * vtz;
          const ftMag = Math.hypot(ftx, fty, ftz);
          if (ftMag > maxFt && ftMag > 1e-9) {
            const sc = maxFt / ftMag;
            ftx *= sc; fty *= sc; ftz *= sc;
          }
          if (ct.isFoot) { if (ct.side > 0) footFL += fn; else footFR += fn; }
          else {
            nonFootF += fn;
            if (bi === BIPED_BODY.HAND_L) palmFL += fn;
            else if (bi === BIPED_BODY.HAND_R) palmFR += fn;
          }
        }
        fwx += fn * nx + ftx;
        fwy += fn * ny + fty;
        fwz += fn * nz + ftz;
      }
    } else {
      st.contactStuck[ci] = 0;
    }

    if (sampleObstacle) {
      const obs = sampleObstacle(wx, wy, wz, ct.radius);
      if (obs && obs.pen > 0) {
        const onx = obs.nx, ony = obs.ny, onz = obs.nz;
        const ovn = vwx * onx + vwy * ony + vwz * onz;
        const oPenEff = Math.min(obs.pen, 0.075);
        const useFootObs = ct.isFoot && !limp;
        const oKn = useFootObs ? (kBodyN * 0.45) : (segMass * 220);
        const oCn = useFootObs ? (cBodyN * 0.65) : (segMass * 36);
        const oMaxFn = useFootObs ? 900 : (segMass * 35);
        const ofn = Math.min(oMaxFn, Math.max(0, oKn * oPenEff - oCn * Math.min(1, oPenEff / 0.01) * ovn));
        if (ofn > 0) {
          const ovtx = vwx - ovn * onx, ovty = vwy - ovn * ony, ovtz = vwz - ovn * onz;
          const oCt = useFootObs ? (cBodyT * 0.5) : (segMass * 22);
          let oftx = -oCt * ovtx, ofty = -oCt * ovty, oftz = -oCt * ovtz;
          const oMax = (obs.mu ?? 0.45) * ofn;
          const om = Math.hypot(oftx, ofty, oftz);
          if (om > oMax && om > 1e-9) { const sc = oMax / om; oftx *= sc; ofty *= sc; oftz *= sc; }
          fwx += ofn * onx + oftx;
          fwy += ofn * ony + ofty;
          fwz += ofn * onz + oftz;
          if (!ct.isFoot) nonFootF += ofn;
        }
      }
    }

    if (fwx !== 0 || fwy !== 0 || fwz !== 0) {
      const fbx = r0 * fwx + r3 * fwy + r6 * fwz;
      const fby = r1 * fwx + r4 * fwy + r7 * fwz;
      const fbz = r2 * fwx + r5 * fwy + r8 * fwz;
      f_ext[fo + 0] += ly * fbz - lz * fby;
      f_ext[fo + 1] += lz * fbx - lx * fbz;
      f_ext[fo + 2] += lx * fby - ly * fbx;
      f_ext[fo + 3] += fbx;
      f_ext[fo + 4] += fby;
      f_ext[fo + 5] += fbz;
    }
  }
  st.footForceL = footFL;
  st.footForceR = footFR;
  st.footContactL = footFL > 15;
  st.footContactR = footFR > 15;
  st.palmContactL = palmFL > 8;
  st.palmContactR = palmFR > 8;
  st.nonFootContactForce = nonFootF;

  // 3. Biological Muscle PD Torques (Semi-Implicit MuJoCo/Featherstone Formulation) + Anatomical ROM Hard Stops.
  //    In Pass 2 we add `dt * kd + dt^2 * kp` to the articulated joint diagonal `D[i]`, solving
  //      (I_eff + dt*kd + dt^2*kp) * qdd = kp*(qDes - q - dt*qd) - kd*qd
  //    which is UNCONDITIONALLY STABLE at 200 Hz even for ultra-light 0.2 kg toes, wrists, clavicles & necks
  //    with ZERO Nyquist chatter, while preserving exact internal action-reaction momentum conservation!
  let powerSum = 0;
  const kLimLimp = 240, cLimLimp = 14;
  // Scale active recovery muscle strength & impedance proportionally to body mass (normalized at 62.5 kg)
  // so 76 kg males and heavier/lighter physiques share identical strength-to-weight dynamics during get-up
  // while leaving normal locomotion & shipboard balance (recovering === false) 100% untouched.
  const massBurst = recovering ? Math.max(0.55, Math.min(1.85, m.totalMass / 62.5)) : 1.0;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    const sp = specs[j];
    const qj = st.q[j], qdj = st.qd[j];
    // During active floor push-up recovery, adult shoulder girdle (clavicle/scapula + shoulder + elbow)
    // exerts peak burst push-up torque (~125-140 N*m) so straight arms lock cleanly under upper-body weight!
    const armBurst = recovering && ((j >= 23 && j <= 28) || (j >= 32 && j <= 37)) ? 2.25 : 1.0;
    const gainMul = massBurst * armBurst;
    let tau = 0;
    if (!passive) {
      const qDes = Math.max(sp.min, Math.min(sp.max, targetQ[j]));
      const kpJ = sp.kp * gainMul, kdJ = sp.kd * gainMul, maxT = sp.maxTau * gainMul;
      tau = kpJ * (qDes - qj - dt * qdj) - kdJ * qdj;
      if (tau > maxT) tau = maxT;
      else if (tau < -maxT) tau = -maxT;
      powerSum += Math.abs(tau * qdj);
    } else {
      const kdPass = Math.max(0.22, sp.kd * 0.08);
      tau = -kdPass * qdj;
    }
    // Active locomotion keeps exact trained anatomical ROM stops; passive/fallen ragdoll uses
    // unconditionally stable semi-implicit ROM stops (paired with dt*cLim + dt^2*kLim in ABA Pass 2)
    // so decoupled 0.23 kg toes & 0.46 kg wrists NEVER launch or chatter during falls!
    if (limp || recovering) {
      if (qj < sp.min) tau += kLimLimp * (sp.min - qj - dt * qdj) - cLimLimp * qdj;
      else if (qj > sp.max) tau += kLimLimp * (sp.max - qj - dt * qdj) - cLimLimp * qdj;
    } else {
      if (qj < sp.min) tau += 520 * (sp.min - qj) - 18 * Math.min(0, qdj);
      else if (qj > sp.max) tau += 520 * (sp.max - qj) - 18 * Math.max(0, qdj);
    }
    st.tau[j] = tau;
  }
  st.energyUsedJ += powerSum * dt;

  // 4. Featherstone ABA Initialization: I^A_i = I_i, p^A_i = v_i x* (I_i v_i) - f_ext_i.
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    const I6 = b.I6;
    const io = i * 36, vo = i * 6;
    for (let k = 0; k < 36; k++) IA[io + k] = I6[k];
    if (b.mass > 0) {
      const v0 = v[vo + 0], v1 = v[vo + 1], v2 = v[vo + 2], v3 = v[vo + 3], v4 = v[vo + 4], v5 = v[vo + 5];
      const h0 = I6[0] * v0 + I6[1] * v1 + I6[2] * v2 + I6[3] * v3 + I6[4] * v4 + I6[5] * v5;
      const h1 = I6[6] * v0 + I6[7] * v1 + I6[8] * v2 + I6[9] * v3 + I6[10] * v4 + I6[11] * v5;
      const h2 = I6[12] * v0 + I6[13] * v1 + I6[14] * v2 + I6[15] * v3 + I6[16] * v4 + I6[17] * v5;
      const h3 = I6[18] * v0 + I6[19] * v1 + I6[20] * v2 + I6[21] * v3 + I6[22] * v4 + I6[23] * v5;
      const h4 = I6[24] * v0 + I6[25] * v1 + I6[26] * v2 + I6[27] * v3 + I6[28] * v4 + I6[29] * v5;
      const h5 = I6[30] * v0 + I6[31] * v1 + I6[32] * v2 + I6[33] * v3 + I6[34] * v4 + I6[35] * v5;
      pA[vo + 0] = (v1 * h2 - v2 * h1) + (v4 * h5 - v5 * h4) - f_ext[vo + 0];
      pA[vo + 1] = (v2 * h0 - v0 * h2) + (v5 * h3 - v3 * h5) - f_ext[vo + 1];
      pA[vo + 2] = (v0 * h1 - v1 * h0) + (v3 * h4 - v4 * h3) - f_ext[vo + 2];
      pA[vo + 3] = (v1 * h5 - v2 * h4) - f_ext[vo + 3];
      pA[vo + 4] = (v2 * h3 - v0 * h5) - f_ext[vo + 4];
      pA[vo + 5] = (v0 * h4 - v1 * h3) - f_ext[vo + 5];
    } else {
      for (let k = 0; k < 6; k++) pA[vo + k] = -f_ext[vo + k];
    }
  }

  // 5. Featherstone ABA Pass 2 (Backward Recursion: leaves 41 -> 1).
  for (let i = BIPED_NUM_BODIES - 1; i >= 1; i--) {
    const b = bodies[i];
    const p = b.parent;
    const jIdx = b.jointIdx;
    const io = i * 36, vo = i * 6, ro = i * 9;
    const ax = b.axis[0], ay = b.axis[1], az = b.axis[2];

    const u0 = IA[io + 0] * ax + IA[io + 1] * ay + IA[io + 2] * az;
    const u1 = IA[io + 6] * ax + IA[io + 7] * ay + IA[io + 8] * az;
    const u2 = IA[io + 12] * ax + IA[io + 13] * ay + IA[io + 14] * az;
    const u3 = IA[io + 18] * ax + IA[io + 19] * ay + IA[io + 20] * az;
    const u4 = IA[io + 24] * ax + IA[io + 25] * ay + IA[io + 26] * az;
    const u5 = IA[io + 30] * ax + IA[io + 31] * ay + IA[io + 32] * az;
    U[vo + 0] = u0; U[vo + 1] = u1; U[vo + 2] = u2;
    U[vo + 3] = u3; U[vo + 4] = u4; U[vo + 5] = u5;

    const spJ = specs[jIdx];
    const qJ = st.q[jIdx];
    const armBurstJ = recovering && ((jIdx >= 23 && jIdx <= 28) || (jIdx >= 32 && jIdx <= 37)) ? 2.25 : 1.0;
    const gainMulJ = massBurst * armBurstJ;
    const atLimLimp = (limp || recovering) && (qJ < spJ.min || qJ > spJ.max);
    const kdPass = Math.max(0.22, spJ.kd * 0.08);
    const impDiag = (!passive ? (dt * spJ.kd * gainMulJ + dt * dt * spJ.kp * gainMulJ) : (dt * kdPass))
      + (atLimLimp ? (dt * cLimLimp + dt * dt * kLimLimp) : 0);
    const Di = ax * u0 + ay * u1 + az * u2 + spJ.arm + impDiag;
    D[i] = Di;
    const invD = 1 / Di;
    const ui = st.tau[jIdx] - (ax * pA[vo + 0] + ay * pA[vo + 1] + az * pA[vo + 2]);
    u[i] = ui;

    for (let r = 0; r < 6; r++) {
      const ur = U[vo + r] * invD;
      const rr = r * 6;
      for (let c = 0; c < 6; c++) {
        Ia_tmp[rr + c] = IA[io + rr + c] - ur * U[vo + c];
      }
    }

    const uOverD = ui * invD;
    const c0 = c_bias[vo + 0], c1 = c_bias[vo + 1], c2 = c_bias[vo + 2];
    const c3 = c_bias[vo + 3], c4 = c_bias[vo + 4], c5 = c_bias[vo + 5];
    for (let r = 0; r < 6; r++) {
      const rr = r * 6;
      pa_tmp[r] = pA[vo + r] + U[vo + r] * uOverD
        + Ia_tmp[rr + 0] * c0 + Ia_tmp[rr + 1] * c1 + Ia_tmp[rr + 2] * c2
        + Ia_tmp[rr + 3] * c3 + Ia_tmp[rr + 4] * c4 + Ia_tmp[rr + 5] * c5;
    }

    const e0 = R_ip[ro + 0], e1 = R_ip[ro + 1], e2 = R_ip[ro + 2];
    const e3 = R_ip[ro + 3], e4 = R_ip[ro + 4], e5 = R_ip[ro + 5];
    const e6 = R_ip[ro + 6], e7 = R_ip[ro + 7], e8 = R_ip[ro + 8];
    const ox = b.offset[0], oy = b.offset[1], oz = b.offset[2];
    const pvo = p * 6;

    const fpX = e0 * pa_tmp[3] + e3 * pa_tmp[4] + e6 * pa_tmp[5];
    const fpY = e1 * pa_tmp[3] + e4 * pa_tmp[4] + e7 * pa_tmp[5];
    const fpZ = e2 * pa_tmp[3] + e5 * pa_tmp[4] + e8 * pa_tmp[5];
    pA[pvo + 0] += (e0 * pa_tmp[0] + e3 * pa_tmp[1] + e6 * pa_tmp[2]) + (oy * fpZ - oz * fpY);
    pA[pvo + 1] += (e1 * pa_tmp[0] + e4 * pa_tmp[1] + e7 * pa_tmp[2]) + (oz * fpX - ox * fpZ);
    pA[pvo + 2] += (e2 * pa_tmp[0] + e5 * pa_tmp[1] + e8 * pa_tmp[2]) + (ox * fpY - oy * fpX);
    pA[pvo + 3] += fpX;
    pA[pvo + 4] += fpY;
    pA[pvo + 5] += fpZ;

    const pio = p * 36;
    const hasOff = (ox !== 0 || oy !== 0 || oz !== 0);
    for (let col = 0; col < 6; col++) {
      let ma0 = 0, ma1 = 0, ma2 = 0, ml0 = 0, ml1 = 0, ml2 = 0;
      if (col < 3) {
        if (col === 0) { ma0 = e0; ma1 = e3; ma2 = e6; }
        else if (col === 1) { ma0 = e1; ma1 = e4; ma2 = e7; }
        else { ma0 = e2; ma1 = e5; ma2 = e8; }
        if (hasOff) {
          const ea0 = col === 0 ? 1 : 0, ea1 = col === 1 ? 1 : 0, ea2 = col === 2 ? 1 : 0;
          const rx = ea1 * oz - ea2 * oy;
          const ry = ea2 * ox - ea0 * oz;
          const rz = ea0 * oy - ea1 * ox;
          ml0 = e0 * rx + e1 * ry + e2 * rz;
          ml1 = e3 * rx + e4 * ry + e5 * rz;
          ml2 = e6 * rx + e7 * ry + e8 * rz;
        }
      } else {
        if (col === 3) { ml0 = e0; ml1 = e3; ml2 = e6; }
        else if (col === 4) { ml0 = e1; ml1 = e4; ml2 = e7; }
        else { ml0 = e2; ml1 = e5; ml2 = e8; }
      }
      const w0 = Ia_tmp[0] * ma0 + Ia_tmp[1] * ma1 + Ia_tmp[2] * ma2 + Ia_tmp[3] * ml0 + Ia_tmp[4] * ml1 + Ia_tmp[5] * ml2;
      const w1 = Ia_tmp[6] * ma0 + Ia_tmp[7] * ma1 + Ia_tmp[8] * ma2 + Ia_tmp[9] * ml0 + Ia_tmp[10] * ml1 + Ia_tmp[11] * ml2;
      const w2 = Ia_tmp[12] * ma0 + Ia_tmp[13] * ma1 + Ia_tmp[14] * ma2 + Ia_tmp[15] * ml0 + Ia_tmp[16] * ml1 + Ia_tmp[17] * ml2;
      const w3 = Ia_tmp[18] * ma0 + Ia_tmp[19] * ma1 + Ia_tmp[20] * ma2 + Ia_tmp[21] * ml0 + Ia_tmp[22] * ml1 + Ia_tmp[23] * ml2;
      const w4 = Ia_tmp[24] * ma0 + Ia_tmp[25] * ma1 + Ia_tmp[26] * ma2 + Ia_tmp[27] * ml0 + Ia_tmp[28] * ml1 + Ia_tmp[29] * ml2;
      const w5 = Ia_tmp[30] * ma0 + Ia_tmp[31] * ma1 + Ia_tmp[32] * ma2 + Ia_tmp[33] * ml0 + Ia_tmp[34] * ml1 + Ia_tmp[35] * ml2;
      const flX = e0 * w3 + e3 * w4 + e6 * w5;
      const flY = e1 * w3 + e4 * w4 + e7 * w5;
      const flZ = e2 * w3 + e5 * w4 + e8 * w5;
      if (hasOff) {
        IA[pio + 0 * 6 + col] += (e0 * w0 + e3 * w1 + e6 * w2) + (oy * flZ - oz * flY);
        IA[pio + 1 * 6 + col] += (e1 * w0 + e4 * w1 + e7 * w2) + (oz * flX - ox * flZ);
        IA[pio + 2 * 6 + col] += (e2 * w0 + e5 * w1 + e8 * w2) + (ox * flY - oy * flX);
      } else {
        IA[pio + 0 * 6 + col] += e0 * w0 + e3 * w1 + e6 * w2;
        IA[pio + 1 * 6 + col] += e1 * w0 + e4 * w1 + e7 * w2;
        IA[pio + 2 * 6 + col] += e2 * w0 + e5 * w1 + e8 * w2;
      }
      IA[pio + 3 * 6 + col] += flX;
      IA[pio + 4 * 6 + col] += flY;
      IA[pio + 5 * 6 + col] += flZ;
    }
  }

  // 6. Floating-Base Pelvis Solve: I^A_0 * a_0 = -p^A_0 (6x6 SPD Cholesky).
  pa_tmp[0] = -pA[0]; pa_tmp[1] = -pA[1]; pa_tmp[2] = -pA[2];
  pa_tmp[3] = -pA[3]; pa_tmp[4] = -pA[4]; pa_tmp[5] = -pA[5];
  solveSPD6(IA, pa_tmp, a);

  // 7. Featherstone ABA Pass 3 (Forward Acceleration Recursion: 1 -> 41).
  for (let i = 1; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    const p = b.parent;
    const jIdx = b.jointIdx;
    const pao = p * 6, cao = i * 6, ro = i * 9;
    const e0 = R_ip[ro + 0], e1 = R_ip[ro + 1], e2 = R_ip[ro + 2];
    const e3 = R_ip[ro + 3], e4 = R_ip[ro + 4], e5 = R_ip[ro + 5];
    const e6 = R_ip[ro + 6], e7 = R_ip[ro + 7], e8 = R_ip[ro + 8];
    const ox = b.offset[0], oy = b.offset[1], oz = b.offset[2];

    const paw0 = a[pao + 0], paw1 = a[pao + 1], paw2 = a[pao + 2];
    const pal0 = a[pao + 3] + (paw1 * oz - paw2 * oy);
    const pal1 = a[pao + 4] + (paw2 * ox - paw0 * oz);
    const pal2 = a[pao + 5] + (paw0 * oy - paw1 * ox);
    const ap0 = e0 * paw0 + e1 * paw1 + e2 * paw2 + c_bias[cao + 0];
    const ap1 = e3 * paw0 + e4 * paw1 + e5 * paw2 + c_bias[cao + 1];
    const ap2 = e6 * paw0 + e7 * paw1 + e8 * paw2 + c_bias[cao + 2];
    const ap3 = e0 * pal0 + e1 * pal1 + e2 * pal2 + c_bias[cao + 3];
    const ap4 = e3 * pal0 + e4 * pal1 + e5 * pal2 + c_bias[cao + 4];
    const ap5 = e6 * pal0 + e7 * pal1 + e8 * pal2 + c_bias[cao + 5];

    const qddj = (u[i] - (U[cao + 0] * ap0 + U[cao + 1] * ap1 + U[cao + 2] * ap2
                        + U[cao + 3] * ap3 + U[cao + 4] * ap4 + U[cao + 5] * ap5)) / D[i];
    st.qdd[jIdx] = qddj;
    const ax = b.axis[0], ay = b.axis[1], az = b.axis[2];
    a[cao + 0] = ap0 + ax * qddj;
    a[cao + 1] = ap1 + ay * qddj;
    a[cao + 2] = ap2 + az * qddj;
    a[cao + 3] = ap3;
    a[cao + 4] = ap4;
    a[cao + 5] = ap5;
  }

  // 8. Semi-Implicit Symplectic Euler Integration (200 Hz) with physical terminal-velocity safeguards.
  for (let k = 0; k < 6; k++) {
    const ak = Math.max(-2000, Math.min(2000, a[k]));
    const vMax = k < 3 ? 16 : 14;
    st.v0[k] = Math.max(-vMax, Math.min(vMax, st.v0[k] + ak * dt));
  }

  st.pos[0] += (R_w[0] * st.v0[3] + R_w[1] * st.v0[4] + R_w[2] * st.v0[5]) * dt;
  st.pos[1] += (R_w[3] * st.v0[3] + R_w[4] * st.v0[4] + R_w[5] * st.v0[5]) * dt;
  st.pos[2] += (R_w[6] * st.v0[3] + R_w[7] * st.v0[4] + R_w[8] * st.v0[5]) * dt;

  const hx = 0.5 * st.v0[0] * dt, hy = 0.5 * st.v0[1] * dt, hz = 0.5 * st.v0[2] * dt;
  const qx = st.quat[0], qy = st.quat[1], qz = st.quat[2], qw = st.quat[3];
  const nqx = qw * hx + qx + qy * hz - qz * hy;
  const nqy = qw * hy + qy + qz * hx - qx * hz;
  const nqz = qw * hz + qz + qx * hy - qy * hx;
  const nqw = qw - qx * hx - qy * hy - qz * hz;
  const qn = Math.hypot(nqx, nqy, nqz, nqw) || 1;
  st.quat[0] = nqx / qn; st.quat[1] = nqy / qn; st.quat[2] = nqz / qn; st.quat[3] = nqw / qn;

  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    const qdd = Math.max(-5000, Math.min(5000, st.qdd[j]));
    st.qd[j] = Math.max(-35, Math.min(35, st.qd[j] + qdd * dt));
    st.q[j] += st.qd[j] * dt;
  }

  st.time += dt;
  const surfPelv = sampleSurface ? sampleSurface(st.pos[0], st.pos[2]) : DEFAULT_SURF;
  const pelvClear = st.pos[1] - surfPelv.y;
  const upY = R_w[4];
  const isDown = pelvClear < 0.48 || upY < 0.45;
  if (isDown) {
    st.fallen = true;
    st.fallTime += dt;
  } else if (!recovering && st.fallen && pelvClear > 0.72 && upY > 0.78) {
    st.fallen = false;
    st.fallTime = 0;
  }
}

export function stepBipedTorqueControl(st, targetQ, env = null, controlDt = BIPED_CONTROL_DT) {
  const nSub = Math.max(1, Math.round(controlDt / BIPED_SUBSTEP_DT));
  const subDt = controlDt / nSub;
  const subEnv = env ? { ...env, dt: subDt } : { dt: subDt };
  for (let s = 0; s < nSub; s++) {
    stepBipedTorqueSubstep(st, targetQ, subEnv);
  }
  updateBipedKinematics(st);
  return st;
}
