// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Full 47-DOF Floating-Base Featherstone Articulated Body Algorithm (ABA) Cinematic Bipedal Physics Engine
// for Waterworld's 206-bone humanoid skeleton (js/crew-skeleton.js + js/human-skeleton-physics.js).
//
// Phase I Physical Fidelity Architecture:
//   - 6-DOF floating-base pelvis (3D position + unit quaternion + spatial velocity) + 41 biological revolute joints
//   - Canonical 3D bone lengths matching rendered male (`captain/body.glb`) and female (`captain-female/body.glb`)
//     continuum skeletons to sub-millimeter precision (eliminating the legacy 58 mm female leg mismatch)
//   - Regional De Leva (1996) trunk/limb mass distribution & CoM offsets (posterior gluteal mass, anterior belly,
//     clavicle-mounted moving shoulder pads, realistic head gyration, distal upper-arm CoM)
//   - True carried-object 6x6 spatial inertia (buckets, barrels, parcels, shoulder yokes fall at exact -g!)
//   - ONE persistent Cartesian implicit ground & obstacle contact law (IA += X^T (dt*C + dt^2*K) X) across ALL
//     controller states (zero passive/fallen/recovering stiffness switches, unconditionally stable at 100 kN/m!)
//   - Active-set bounded implicit PD + Hill torque-velocity curve + first-order Ca2+ agonist/antagonist muscle
//     activation dynamics + asymmetric physiological strength limits + always-on semi-implicit anatomical ROM stops
//   - 61-pair zero-allocation flesh/capsule body-on-body self-collision with offline rest-pose slop & exact
//     Newton's 3rd Law (+/-F at shared world midpoint, conserving zero-g linear & angular momentum!)

import { CREW_REST_MALE_PLACES, CREW_SLOT } from './crew-skeleton.js';
import { WORLD_GRAVITY_MPS2, COBBLE_FRICTION } from './world-physics-core.js';

export const BIPED_NUM_JOINTS = 41;
export const BIPED_NUM_BODIES = 1 + BIPED_NUM_JOINTS; // body 0 = floating pelvis, 1..41 = revolute links
export const BIPED_TOTAL_DOF  = 6 + BIPED_NUM_JOINTS; // 47 DOF core body (+ 44 DOF hands = 91 DOF total!)
export const BIPED_SUBSTEP_DT = 0.005; // 200 Hz symplectic Featherstone physics
export const BIPED_CONTROL_DT = 0.020; // 50 Hz neural robotics policy (4 substeps per policy tick)

// Canonical female 206-bone continuum rest landmarks measured directly from `assets/crew/continuum/*-female/body.glb`
// (identical across captain-female, villager-female, algonquian-female, andean-female, caribbean-female, maya-female).
// Exact leg sum = 371.0 mm thigh + 379.9 mm shin = 750.9 mm (0.0 mm mismatch against rendered female avatars!).
const FEMALE_CONTINUUM_REST = Object.freeze({
  pelvis:     [ 0.0000, 0.9159, -0.0111],
  spine_01:   [ 0.0000, 1.0356, -0.0046],
  spine_02:   [ 0.0000, 1.1644, -0.0128],
  neck_01:    [ 0.0000, 1.4099, -0.0572],
  head:       [ 0.0000, 1.5086, -0.0308],
  clavicle_l: [ 0.0513, 1.3637, -0.0572],
  upperarm_l: [ 0.1562, 1.3572, -0.0836],
  lowerarm_l: [ 0.3933, 1.3506, -0.0967],
  hand_l:     [ 0.5984, 1.3499, -0.0456],
  thigh_l:    [ 0.0922, 0.8566, -0.0111],
  calf_l:     [ 0.0889, 0.4857, -0.0046],
  foot_l:     [ 0.0923, 0.1141, -0.0836],
  ball_l:     [ 0.1450, 0.0285,  0.0284],
});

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

// Per-muscle-group physiological fiber-type profiles (slow-twitch postural Type I vs mixed vs fast-twitch phasic Type II):
//   tauAct / tauDeact = Ca2+ excitation-contraction rise & relaxation constants (seconds)
//   srsFloor          = low baseline tonic neural drive (0.05) — ZERO fake 32% instant torque reserve!
export const BIPED_MUSCLE_GROUPS = Object.freeze({
  trunk:  Object.freeze({ tauAct: 0.026, tauDeact: 0.072, srsFloor: 0.05, isUpper: false }),
  neck:   Object.freeze({ tauAct: 0.014, tauDeact: 0.042, srsFloor: 0.05, isUpper: true }),
  leg:    Object.freeze({ tauAct: 0.014, tauDeact: 0.044, srsFloor: 0.05, isUpper: false }),
  ankle:  Object.freeze({ tauAct: 0.015, tauDeact: 0.048, srsFloor: 0.05, isUpper: false }),
  arm:    Object.freeze({ tauAct: 0.013, tauDeact: 0.038, srsFloor: 0.04, isUpper: true }),
  distal: Object.freeze({ tauAct: 0.011, tauDeact: 0.032, srsFloor: 0.04, isUpper: true }),
});

// Joint biological parameters (Anderson, Madigan & Nussbaum 2007; Danneskiold-Samsøe 2009; Vasavada 2001):
//   - Sex-specific directional isometric caps (`tauM_pos/neg` male 76 kg, `tauF_pos/neg` female 62.5 kg athletic baseline)
//   - Directional Force-Length optimal angles & widths (`qOptPos/qWidPos`, `qOptNeg/qWidNeg`)
//   - Directional Hill maximum unloaded shortening speeds (`vMaxPos`, `vMaxNeg` rad/s) & Ca2+ fiber dynamics (`group`)
//   - Stiff progressive implicit ROM ligament stop stiffness `kRom` (decoupled from muscle strength; <3 deg hyperextension!)
//   - True physical distal armatures (`toe 0.00022`, `wrist 0.00028`, `forearm 0.00040`)
const mkSpec = (
  name, min, max, kp, kd,
  tauMPos, tauMNeg, tauFPos, tauFNeg,
  arm, def, vMaxPos, vMaxNeg,
  qOptPos, qWidPos, qOptNeg, qWidNeg,
  kRom, group = 'leg',
) => {
  const mg = BIPED_MUSCLE_GROUPS[group];
  return Object.freeze({
    name, min, max, kp, kd,
    maxTauPos: tauMPos, maxTauNeg: tauMNeg,
    maxTauPosF: tauFPos, maxTauNegF: tauFNeg,
    maxTau: Math.max(tauMPos, tauMNeg),
    arm, def,
    vMaxPos, vMaxNeg, vMax: 0.5 * (vMaxPos + vMaxNeg),
    qOptPos, qWidPos, qOptNeg, qWidNeg,
    kRom, group,
    tauAct: mg.tauAct, tauDeact: mg.tauDeact, srsFloor: mg.srsFloor, isUpper: mg.isUpper,
    alphaRise5ms: 1 - Math.exp(-BIPED_SUBSTEP_DT / mg.tauAct),
    alphaDecay5ms: 1 - Math.exp(-BIPED_SUBSTEP_DT / mg.tauDeact),
  });
};

export const BIPED_JOINT_SPECS = Object.freeze([
  // 0..2: Lumbar spine (L1-L5) — slow-twitch postural core (+flex rectus abdominis/obliques + IAP, -ext erector spinae; anatomical ALL/facet limit -15 deg)
  mkSpec('lumbar_pitch',  -0.26, 0.78, 340, 44,  215, 245, 152, 178, 0.014,  0.02,  8.5,  8.0,  0.14, 1.35,  0.22, 1.35, 1400, 'trunk'),
  mkSpec('lumbar_roll',   -0.40, 0.40, 290, 36,  190, 190, 138, 138, 0.012,  0.00,  8.0,  8.0,  0.00, 1.20,  0.00, 1.20, 1300, 'trunk'),
  mkSpec('lumbar_yaw',    -0.45, 0.45, 175, 22,  125, 125,  90,  90, 0.010,  0.00,  9.0,  9.0,  0.00, 1.25,  0.00, 1.25, 1100, 'trunk'),
  // 3..5: Thoracic ribcage (T1-T12) — ribcage & spinous processes physically limit backward extension to -8 deg (-0.14 rad)!
  mkSpec('thorax_pitch',  -0.14, 0.58, 310, 40,  185, 210, 130, 152, 0.012,  0.02,  8.5,  8.0,  0.12, 1.30,  0.18, 1.30, 1400, 'trunk'),
  mkSpec('thorax_roll',   -0.38, 0.38, 260, 32,  170, 170, 124, 124, 0.010,  0.00,  8.0,  8.0,  0.00, 1.20,  0.00, 1.20, 1300, 'trunk'),
  mkSpec('thorax_yaw',    -0.55, 0.55, 160, 20,  115, 115,  82,  82, 0.009,  0.00,  9.5,  9.5,  0.00, 1.35,  0.00, 1.35, 1100, 'trunk'),
  // 6..8: Cervical spine & skull (C1-C7; Vasavada 2001 — deep neck flexors + sternocleidomastoid + splenius capitis)
  mkSpec('neck_pitch',    -0.52, 0.62,  48, 6.2,  34,  46,  22,  30, 0.0025,  0.00, 11.0, 11.0,  0.04, 1.25, -0.04, 1.25,  380, 'neck'),
  mkSpec('neck_roll',     -0.46, 0.46,  42, 5.5,  30,  30,  20,  20, 0.0025,  0.00, 11.0, 11.0,  0.00, 1.15,  0.00, 1.15,  380, 'neck'),
  mkSpec('neck_yaw',      -1.15, 1.15,  30, 4.2,  18,  18,  12,  12, 0.0020,  0.00, 12.0, 12.0,  0.00, 1.65,  0.00, 1.65,  360, 'neck'),
  // 9..15: Left leg (Anderson 2007 + Dorn/Schache 2012 athletic sprint physiology & Achilles series-elastic recoil;
  //        athletic swing damping avoids overdamped molasses during 12-18 rad/s sprinting!)
  mkSpec('hip_l_pitch',   -0.44, 2.25, 265, 16.0, 185, 290, 145, 225, 0.014,  0.08, 21.0, 20.0, -0.20, 1.75,  1.05, 1.85, 1200, 'leg'),
  mkSpec('hip_l_roll',    -0.36, 0.88, 175, 20.0, 142, 152, 110, 118, 0.011,  0.02, 12.5, 12.5,  0.05, 1.35,  0.15, 1.35, 1200, 'leg'),
  mkSpec('hip_l_yaw',     -0.52, 0.52,  85, 10.0,  72,  72,  54,  54, 0.007,  0.00, 13.0, 13.0,  0.00, 1.30,  0.00, 1.30,  900, 'leg'),
  mkSpec('knee_l',         0.00, 2.40, 240, 13.5, 155, 285, 112, 205, 0.010,  0.16, 24.0, 23.0,  0.55, 1.55,  1.15, 1.45, 2000, 'leg'),
  mkSpec('ankle_l_p',     -0.96, 0.68, 185,  9.5,  50, 215,  36, 155, 0.005,  0.095,16.0, 18.5, -0.22, 0.90,  0.30, 0.95,  800, 'ankle'),
  mkSpec('ankle_l_r',     -0.46, 0.46,  72,  8.5,  40,  36,  28,  25, 0.003,  0.00, 13.0, 13.0,  0.00, 1.05,  0.00, 1.05,  500, 'ankle'),
  mkSpec('toe_l_pitch',   -0.22, 0.96,  32,  2.2,  12,  34,   9,  24, 0.00022,0.00, 20.0, 20.0,  0.25, 1.15,  0.45, 1.15,  280, 'ankle'),
  // 16..22: Right leg (exact bilateral mirror)
  mkSpec('hip_r_pitch',   -0.44, 2.25, 265, 16.0, 185, 290, 145, 225, 0.014,  0.08, 21.0, 20.0, -0.20, 1.75,  1.05, 1.85, 1200, 'leg'),
  mkSpec('hip_r_roll',    -0.36, 0.88, 175, 20.0, 142, 152, 110, 118, 0.011,  0.02, 12.5, 12.5,  0.05, 1.35,  0.15, 1.35, 1200, 'leg'),
  mkSpec('hip_r_yaw',     -0.52, 0.52,  85, 10.0,  72,  72,  54,  54, 0.007,  0.00, 13.0, 13.0,  0.00, 1.30,  0.00, 1.30,  900, 'leg'),
  mkSpec('knee_r',         0.00, 2.40, 240, 13.5, 155, 285, 112, 205, 0.010,  0.16, 24.0, 23.0,  0.55, 1.55,  1.15, 1.45, 2000, 'leg'),
  mkSpec('ankle_r_p',     -0.96, 0.68, 185,  9.5,  50, 215,  36, 155, 0.005,  0.095,16.0, 18.5, -0.22, 0.90,  0.30, 0.95,  800, 'ankle'),
  mkSpec('ankle_r_r',     -0.46, 0.46,  72,  8.5,  40,  36,  28,  25, 0.003,  0.00, 13.0, 13.0,  0.00, 1.05,  0.00, 1.05,  500, 'ankle'),
  mkSpec('toe_r_pitch',   -0.22, 0.96,  32,  2.2,  12,  34,   9,  24, 0.00022,0.00, 20.0, 20.0,  0.25, 1.15,  0.45, 1.15,  280, 'ankle'),
  // 23..31: Left arm (athletic sailor/adult isometric baseline — supports true rigid-abs push-up & sail hauling!)
  mkSpec('clav_l_elev',   -0.18, 0.42,  52, 5.8,  58,  54,  40,  38, 0.0025,  0.00, 12.0, 12.0,  0.10, 1.00,  0.10, 1.00,  400, 'arm'),
  mkSpec('clav_l_protr',  -0.28, 0.34,  48, 5.4,  54,  52,  38,  36, 0.0025,  0.02, 12.0, 12.0,  0.05, 1.00,  0.05, 1.00,  400, 'arm'),
  mkSpec('sh_l_pitch',    -1.30, 2.85,  96, 10.5, 92, 112,  64,  78, 0.0040,  0.04, 18.0, 18.0,  0.50, 2.00,  0.90, 2.00, 1200, 'arm'),
  mkSpec('sh_l_roll',     -0.22, 2.25,  88,  9.5, 82, 115,  58,  78, 0.0040,  0.18, 17.0, 17.0,  0.45, 1.75,  0.80, 1.75, 1200, 'arm'),
  mkSpec('sh_l_yaw',      -1.35, 1.35,  46,  5.0, 44,  66,  30,  44, 0.0020, -0.06, 19.0, 19.0,  0.00, 1.70,  0.00, 1.70,  900, 'arm'),
  mkSpec('elbow_l',        0.00, 2.45,  92,  9.5, 78,  76,  54,  52, 0.0025,  0.22, 20.0, 20.0,  1.45, 1.50,  1.25, 1.60, 2000, 'arm'),
  mkSpec('forearm_l_tw',  -1.45, 1.45,  11, 1.4,  11,  11,   7,   7, 0.00040,-0.16, 22.0, 22.0,  0.00, 1.85,  0.00, 1.85,  300, 'distal'),
  mkSpec('wrist_l_pitch', -1.45, 1.15,  14, 1.6,  22,  16,  13,  10, 0.00028, 0.04, 24.0, 24.0,  0.10, 1.45, -0.25, 1.45,  320, 'distal'),
  mkSpec('wrist_l_roll',  -0.55, 0.42,  11, 1.3,  13,  13,   8,   8, 0.00028, 0.00, 24.0, 24.0,  0.00, 1.15,  0.00, 1.15,  300, 'distal'),
  // 32..40: Right arm (exact bilateral mirror)
  mkSpec('clav_r_elev',   -0.18, 0.42,  52, 5.8,  58,  54,  40,  38, 0.0025,  0.00, 12.0, 12.0,  0.10, 1.00,  0.10, 1.00,  400, 'arm'),
  mkSpec('clav_r_protr',  -0.28, 0.34,  48, 5.4,  54,  52,  38,  36, 0.0025,  0.02, 12.0, 12.0,  0.05, 1.00,  0.05, 1.00,  400, 'arm'),
  mkSpec('sh_r_pitch',    -1.30, 2.85,  96, 10.5, 92, 112,  64,  78, 0.0040,  0.04, 18.0, 18.0,  0.50, 2.00,  0.90, 2.00, 1200, 'arm'),
  mkSpec('sh_r_roll',     -0.22, 2.25,  88,  9.5, 82, 115,  58,  78, 0.0040,  0.18, 17.0, 17.0,  0.45, 1.75,  0.80, 1.75, 1200, 'arm'),
  mkSpec('sh_r_yaw',      -1.35, 1.35,  46,  5.0, 44,  66,  30,  44, 0.0020, -0.06, 19.0, 19.0,  0.00, 1.70,  0.00, 1.70,  900, 'arm'),
  mkSpec('elbow_r',        0.00, 2.45,  92,  9.5, 78,  76,  54,  52, 0.0025,  0.22, 20.0, 20.0,  1.45, 1.50,  1.25, 1.60, 2000, 'arm'),
  mkSpec('forearm_r_tw',  -1.45, 1.45,  11, 1.4,  11,  11,   7,   7, 0.00040,-0.16, 22.0, 22.0,  0.00, 1.85,  0.00, 1.85,  300, 'distal'),
  mkSpec('wrist_r_pitch', -1.45, 1.15,  14, 1.6,  22,  16,  13,  10, 0.00028, 0.04, 24.0, 24.0,  0.10, 1.45, -0.25, 1.45,  320, 'distal'),
  mkSpec('wrist_r_roll',  -0.55, 0.42,  11, 1.3,  13,  13,   8,   8, 0.00028, 0.00, 24.0, 24.0,  0.00, 1.15,  0.00, 1.15,  300, 'distal'),
]);

// --- 6D Spatial Algebra & 3x3 / 6x6 Matrix Helpers (Zero-Allocation Float64) ---

function makeSpatialInertia(mass, cx, cy, cz, ixx, iyy, izz) {
  const I = new Float64Array(36);
  if (mass <= 0) return I;
  addSpatialInertiaTo(I, 0, mass, cx, cy, cz, ixx, iyy, izz);
  return I;
}

function addSpatialInertiaTo(dst, off, mass, cx, cy, cz, ixx, iyy, izz) {
  if (mass <= 0) return;
  const cx2 = cx * cx, cy2 = cy * cy, cz2 = cz * cz;
  const mxy = -mass * cx * cy, mxz = -mass * cx * cz, myz = -mass * cy * cz;
  dst[off + 0]  += ixx + mass * (cy2 + cz2);
  dst[off + 1]  += mxy;
  dst[off + 2]  += mxz;
  dst[off + 6]  += mxy;
  dst[off + 7]  += iyy + mass * (cx2 + cz2);
  dst[off + 8]  += myz;
  dst[off + 12] += mxz;
  dst[off + 13] += myz;
  dst[off + 14] += izz + mass * (cx2 + cy2);
  dst[off + 4]  += -mass * cz; dst[off + 5]  +=  mass * cy;
  dst[off + 9]  +=  mass * cz; dst[off + 11] += -mass * cx;
  dst[off + 15] += -mass * cy; dst[off + 16] +=  mass * cx;
  dst[off + 19] +=  mass * cz; dst[off + 20] += -mass * cy;
  dst[off + 24] += -mass * cz; dst[off + 26] +=  mass * cx;
  dst[off + 30] +=  mass * cy; dst[off + 31] += -mass * cx;
  dst[off + 21] += mass; dst[off + 28] += mass; dst[off + 35] += mass;
}

// Add symmetric rank-3 Cartesian implicit contact impedance X^T M X into IA[io..io+35],
// where X = [-[l]x | I_3] and M = mn * (nb nb^T) + mt * (I_3 - nb nb^T).
function addContactImpedance6(IA, io, lx, ly, lz, nbx, nby, nbz, mn, mt) {
  const dm = mn - mt;
  const M00 = mt + dm * nbx * nbx;
  const M01 = dm * nbx * nby;
  const M02 = dm * nbx * nbz;
  const M11 = mt + dm * nby * nby;
  const M12 = dm * nby * nbz;
  const M22 = mt + dm * nbz * nbz;

  // L = [l]x * M (top-right 3x3 block; bottom-left is L^T)
  const L00 = ly * M02 - lz * M01;
  const L10 = lz * M00 - lx * M02;
  const L20 = lx * M01 - ly * M00;
  const L01 = ly * M12 - lz * M11;
  const L11 = lz * M01 - lx * M12;
  const L21 = lx * M11 - ly * M01;
  const L02 = ly * M22 - lz * M12;
  const L12 = lz * M02 - lx * M22;
  const L22 = lx * M12 - ly * M02;

  // A = L * (-[l]x) (symmetric top-left 3x3 block)
  const A00 = -L01 * lz + L02 * ly;
  const A01 =  L00 * lz - L02 * lx;
  const A02 = -L00 * ly + L01 * lx;
  const A11 =  L10 * lz - L12 * lx;
  const A12 = -L10 * ly + L11 * lx;
  const A22 = -L20 * ly + L21 * lx;

  IA[io + 0]  += A00; IA[io + 1]  += A01; IA[io + 2]  += A02;
  IA[io + 6]  += A01; IA[io + 7]  += A11; IA[io + 8]  += A12;
  IA[io + 12] += A02; IA[io + 13] += A12; IA[io + 14] += A22;

  IA[io + 3]  += L00; IA[io + 4]  += L01; IA[io + 5]  += L02;
  IA[io + 9]  += L10; IA[io + 10] += L11; IA[io + 11] += L12;
  IA[io + 15] += L20; IA[io + 16] += L21; IA[io + 17] += L22;

  IA[io + 18] += L00; IA[io + 19] += L10; IA[io + 20] += L20;
  IA[io + 24] += L01; IA[io + 25] += L11; IA[io + 26] += L21;
  IA[io + 30] += L02; IA[io + 31] += L12; IA[io + 32] += L22;

  IA[io + 21] += M00; IA[io + 22] += M01; IA[io + 23] += M02;
  IA[io + 27] += M01; IA[io + 28] += M11; IA[io + 29] += M12;
  IA[io + 33] += M02; IA[io + 34] += M12; IA[io + 35] += M22;
}

function gyrationInertia(mass, length, kx, ky, kz) {
  const lx = kx * length, ly = ky * length, lz = kz * length;
  return [mass * lx * lx, mass * ly * ly, mass * lz * lz];
}

function boxInertia(mass, sx, sy, sz) {
  return [
    mass * (sy * sy + sz * sz) / 12,
    mass * (sx * sx + sz * sz) / 12,
    mass * (sx * sx + sy * sy) / 12,
  ];
}

// Zero-allocation Ericson RTCD 5.1.9 closest points between two 3D line segments P1-Q1 and P2-Q2.
// Writes [cAx, cAy, cAz, cBx, cBy, cBz] into `out6`.
const segScratch = new Float64Array(6);
function closestPtSegmentSegment(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z, out6) {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  const EPS = 1e-10;
  let s = 0, t = 0;
  if (a <= EPS && e <= EPS) {
    s = 0; t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > EPS ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  out6[0] = p1x + d1x * s; out6[1] = p1y + d1y * s; out6[2] = p1z + d1z * s;
  out6[3] = p2x + d2x * t; out6[4] = p2y + d2y * t; out6[5] = p2z + d2z * t;
}

// Hill muscle force-velocity curve (strict zero concentric floor at v >= vMax — ZERO infinite positive power!):
//   vRel in [0, 1): hyperbolic concentric dropoff (~0.61 at 180 deg/s for knee vMax=19 rad/s, matching dynamometer data!)
//   vRel >= 1.0:    0.0 (unloaded shortening ceiling)
//   vRel < 0:       eccentric lengthening rises smoothly to 1.35x isometric during load acceptance & braking
function hillForceVelocity(vRel) {
  if (vRel >= 1.0) return 0.0;
  if (vRel >= 0.0) return (1.0 - vRel) / (1.0 + 2.2 * vRel);
  const ve = -vRel;
  return 1.0 + 0.35 * ve / (0.25 + ve);
}

// Smooth physiological directional Force-Length curve (Anderson, Madigan & Nussbaum 2007)
function forceLengthFactor(q, qOpt, w) {
  const u = (q - qOpt) / w;
  const f = Math.exp(-u * u);
  return f < 0.25 ? 0.25 : f;
}

// Bounded smooth exponential for conservative Silder (2007) / Riener & Edrich (1999) passive tissue coupling:
//   Exact exp(s) for s <= 2.2, C1 linear slope continuation above s > 2.2 so extreme recovery poses never explode!
const PASS_S_LIN = 2.2;
const PASS_E_LIN = Math.exp(PASS_S_LIN);
function softExpVal(s) {
  if (s <= -6.0) return 0.0;
  return s <= PASS_S_LIN ? Math.exp(s) : PASS_E_LIN * (1.0 + (s - PASS_S_LIN));
}
function softExpDeriv(s) {
  if (s <= -6.0) return 0.0;
  return s <= PASS_S_LIN ? Math.exp(s) : PASS_E_LIN;
}

// Build exact 42-body (1 floating base + 41 revolute joints = 47 DOF) anthropometric biped model
// directly from Waterworld's real 206-bone skeleton coordinates & De Leva (1996) regional mass distribution.
const modelCache = new Map();
export function buildBipedTorqueModel({ sex = 'male', massKg = null } = {}) {
  const female = sex === 'female';
  const totalMass = massKg ?? (female ? 62.5 : 76.0);
  const cacheKey = `${female ? 'f' : 'm'}_${totalMass.toFixed(2)}`;
  if (modelCache.has(cacheKey)) return modelCache.get(cacheKey);

  const P = CREW_REST_MALE_PLACES;
  const pick = (name) => (female ? FEMALE_CONTINUUM_REST[name] : P[CREW_SLOT[name]]);
  const pelv = pick('pelvis');
  const sp1  = pick('spine_01');
  const sp2  = pick('spine_02');
  const neck = pick('neck_01');
  const head = pick('head');
  const clL  = pick('clavicle_l');
  const shL  = pick('upperarm_l');
  const elL  = pick('lowerarm_l');
  const haL  = pick('hand_l');
  const thL  = pick('thigh_l');
  const caL  = pick('calf_l');
  const foL  = pick('foot_l');
  const baL  = pick('ball_l');

  // Exact 3D Euclidean bone lengths matching rendered male & female continuum GLBs to < 0.5 mm!
  const hipHalfX  = Math.abs(thL[0]);
  const hipDropY  = thL[1] - pelv[1];
  const thighLen  = Math.hypot(thL[0] - caL[0], thL[1] - caL[1], thL[2] - caL[2]);  // 0.3885 m (M) / 0.3710 m (F)
  const shinLen   = Math.hypot(caL[0] - foL[0], caL[1] - foL[1], caL[2] - foL[2]);  // 0.3978 m (M) / 0.3799 m (F)
  const ankleH    = Math.max(0.085, foL[1]);                                        // 0.1247 m (M) / 0.1141 m (F)
  const footFwd   = Math.max(0.11, baL[2] - foL[2]);                                // ~0.115 m ankle -> metatarsal ball
  const spineUpY  = sp1[1] - pelv[1];
  const lumbarLen = Math.max(0.11, sp2[1] - sp1[1]);
  const thoraxLen = Math.max(0.22, neck[1] - sp2[1]);
  const torsoLen  = lumbarLen + thoraxLen;
  const neckLen   = head[1] - neck[1];
  const clavRootX = Math.max(0.045, Math.abs(clL[0]));
  const shHalfX   = Math.abs(shL[0]);
  const clavLen   = Math.max(0.085, shHalfX - clavRootX);
  const clavUpY   = clL[1] - sp2[1];
  const clavBackZ = (clL[2] - sp2[2]) * 0.35;
  const upperArmL = Math.hypot(elL[0] - shL[0], elL[1] - shL[1], elL[2] - shL[2]);
  const foreArmL  = Math.hypot(haL[0] - elL[0], haL[1] - elL[1], haL[2] - elL[2]);
  const handLen   = female ? 0.165 : 0.185;
  const standPelvisY = ankleH + shinLen + thighLen - hipDropY;                      // ~0.973 m (M) / ~0.924 m (F)

  // Exact De Leva (1996) regional mass fractions — clavicles deducted from Thorax (rawSum = 1.0000, zero double-counting!).
  const mClav     = totalMass * 0.0040; // per side (clavicle + deltoid cap; carved from upper trunk!)
  const mPelvis   = totalMass * (female ? 0.1247 : 0.1117); // pelvis + gluteal tissue
  const mLumbar   = totalMass * (female ? 0.1465 : 0.1633); // middle trunk: L1-L5 + abdomen/belly/viscera
  const mThorax   = totalMass * (female ? 0.1545 : 0.1596) - 2 * mClav; // upper trunk minus both moving clavicles!
  const mHead     = totalMass * (female ? 0.0668 : 0.0694); // cervical spine + cranium + mandible
  const mThigh    = totalMass * (female ? 0.1478 : 0.1416); // per side
  const mShin     = totalMass * (female ? 0.0481 : 0.0433); // per side
  const mFoot     = totalMass * (female ? 0.0129 : 0.0137); // per side (78% hindfoot / 22% articulated forefoot+toes)
  const mUpperArm = totalMass * (female ? 0.0255 : 0.0271); // per side
  const mForeArm  = totalMass * (female ? 0.0138 : 0.0162); // per side (ulna + radius)
  const mHand     = totalMass * (female ? 0.0056 : 0.0061); // per side (De Leva 0.61% M / 0.56% F)
  const rawSum = mPelvis + mLumbar + mThorax + mHead
    + 2 * (mClav + mThigh + mShin + mFoot + mUpperArm + mForeArm + mHand);
  const ms = totalMass / rawSum;
  const sW = female ? 0.93 : 1.0;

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

  // Exact De Leva (1996) centroidal radii of gyration & Dumas (2007) 3D AP/ML CoM offsets!
  const thighComY = -(female ? 0.3612 : 0.4095) * thighLen;
  const thighComZ = -(female ? 0.077 : 0.041) * thighLen; // posterior hamstring/gluteal flesh offset
  const thighComX = (female ? 0.009 : 0.016) * thighLen;
  const thighI = female
    ? gyrationInertia(mThigh, thighLen, 0.369, 0.162, 0.364)
    : gyrationInertia(mThigh, thighLen, 0.329, 0.149, 0.329);

  const shinComY = -(female ? 0.4352 : 0.4395) * shinLen;
  const shinComZ = -(female ? 0.049 : 0.048) * shinLen; // posterior gastrocnemius calf belly
  const shinI = female
    ? gyrationInertia(mShin, shinLen, 0.271, 0.093, 0.267)
    : gyrationInertia(mShin, shinLen, 0.255, 0.103, 0.249);

  const uArmComY = -(female ? 0.5754 : 0.5772) * upperArmL;
  const uArmComZ = (female ? -0.025 : 0.010) * upperArmL;
  const uArmI = female
    ? gyrationInertia(mUpperArm, upperArmL, 0.278, 0.148, 0.260)
    : gyrationInertia(mUpperArm, upperArmL, 0.285, 0.158, 0.269);

  const fArmI1 = female
    ? gyrationInertia(mForeArm * 0.45, foreArmL * 0.52, 0.261, 0.094, 0.257)
    : gyrationInertia(mForeArm * 0.45, foreArmL * 0.52, 0.276, 0.121, 0.265);
  const fArmI2 = female
    ? gyrationInertia(mForeArm * 0.55, foreArmL * 0.52, 0.261, 0.094, 0.257)
    : gyrationInertia(mForeArm * 0.55, foreArmL * 0.52, 0.276, 0.121, 0.265);

  const handComY = -(female ? 0.3427 : 0.3624) * handLen;
  const handI = female
    ? gyrationInertia(mHand, handLen, 0.244, 0.154, 0.208)
    : gyrationInertia(mHand, handLen, 0.288, 0.184, 0.235);

  const headH = female ? 0.284 : 0.281; // measured GLB C7/neck_01 -> vertex crown height
  const headComY = female ? (neckLen + 0.062) : (neckLen + 0.052);
  const headI = female
    ? gyrationInertia(mHead, headH, 0.271, 0.261, 0.295)
    : gyrationInertia(mHead, headH, 0.303, 0.261, 0.315);

  const footLen = female ? 0.235 : 0.255;
  const footComZ = (female ? 0.12 : 0.16) * footFwd; // matches De Leva 0.401 / 0.442 heel-to-toe composite foot CoM!
  const footI = gyrationInertia(mFoot * 0.78, footLen, 0.257, 0.245, 0.124);
  const toeI = gyrationInertia(mFoot * 0.22, 0.080, 0.28, 0.26, 0.18);

  // Body 0: Floating-base Pelvis + posterior gluteal mass offset (ground contacts unified from flesh capsules below!)
  addBody(0, -1, [0, 0, 0], null, -1, mPelvis, [0, -0.014, -0.022], boxInertia(mPelvis, 0.28 * sW, 0.16, 0.22 * sW));

  // Bodies 1..3: Lumbar Spine & Abdomen (female trunk CoM shifted +0.05 upward to match De Leva 0.496!)
  addBody(1, 0, [0, spineUpY, 0], [1, 0, 0], BIPED_J.LUMBAR_PITCH, 0, [0, 0, 0], null);
  addBody(2, 1, [0, 0, 0], [0, 0, -1], BIPED_J.LUMBAR_ROLL, 0, [0, 0, 0], null);
  addBody(3, 2, [0, 0, 0], [0, 1, 0], BIPED_J.LUMBAR_YAW, mLumbar, [0, lumbarLen * (female ? 0.56 : 0.50), 0.024], boxInertia(mLumbar, 0.27 * sW, lumbarLen, 0.22 * sW));

  // Bodies 4..6: Thoracic Ribcage
  addBody(4, 3, [0, lumbarLen, 0], [1, 0, 0], BIPED_J.THORAX_PITCH, 0, [0, 0, 0], null);
  addBody(5, 4, [0, 0, 0], [0, 0, -1], BIPED_J.THORAX_ROLL, 0, [0, 0, 0], null);
  addBody(6, 5, [0, 0, 0], [0, 1, 0], BIPED_J.THORAX_YAW, mThorax, [0, thoraxLen * (female ? 0.56 : 0.50), female ? 0.022 : 0.012], boxInertia(mThorax, 0.32 * sW, thoraxLen, 0.23 * sW));

  // Bodies 7..9: 3-DOF Cervical Spine & Skull
  addBody(7, 6, [0, thoraxLen, 0], [1, 0, 0], BIPED_J.NECK_PITCH, 0, [0, 0, 0], null);
  addBody(8, 7, [0, 0, 0], [0, 0, -1], BIPED_J.NECK_ROLL, 0, [0, 0, 0], null);
  addBody(9, 8, [0, 0, 0], [0, 1, 0], BIPED_J.NECK_YAW, mHead, [0, headComY, 0.010], headI);

  // Bodies 10..16: Left Leg (3-DOF hip -> knee -> 2-DOF ankle -> MTP toe-break)
  const toeOffY = -ankleH + 0.032;
  const toeOffZ = footFwd + 0.016;
  addBody(10, 0,  [hipHalfX, hipDropY, 0], [-1, 0, 0], BIPED_J.HIP_L_PITCH, 0, [0, 0, 0], null);
  addBody(11, 10, [0, 0, 0], [0, 0, 1], BIPED_J.HIP_L_ROLL, 0, [0, 0, 0], null);
  addBody(12, 11, [0, 0, 0], [0, 1, 0], BIPED_J.HIP_L_YAW, mThigh, [thighComX, thighComY, thighComZ], thighI);
  addBody(13, 12, [0, -thighLen, 0], [1, 0, 0], BIPED_J.KNEE_L, mShin, [0, shinComY, shinComZ], shinI);
  addBody(14, 13, [0, -shinLen, 0], [-1, 0, 0], BIPED_J.ANKLE_L_PITCH, 0, [0, 0, 0], null);
  addBody(15, 14, [0, 0, 0], [0, 0, 1], BIPED_J.ANKLE_L_ROLL, mFoot * 0.78, [0, -ankleH * 0.55, footComZ], footI);
  addBody(16, 15, [0, toeOffY, toeOffZ], [-1, 0, 0], BIPED_J.TOE_L_PITCH, mFoot * 0.22, [0, -0.008, 0.030], toeI);

  // Bodies 17..23: Right Leg (strict bilateral mirror!)
  addBody(17, 0,  [-hipHalfX, hipDropY, 0], [-1, 0, 0], BIPED_J.HIP_R_PITCH, 0, [0, 0, 0], null);
  addBody(18, 17, [0, 0, 0], [0, 0, -1], BIPED_J.HIP_R_ROLL, 0, [0, 0, 0], null);
  addBody(19, 18, [0, 0, 0], [0, -1, 0], BIPED_J.HIP_R_YAW, mThigh, [-thighComX, thighComY, thighComZ], thighI);
  addBody(20, 19, [0, -thighLen, 0], [1, 0, 0], BIPED_J.KNEE_R, mShin, [0, shinComY, shinComZ], shinI);
  addBody(21, 20, [0, -shinLen, 0], [-1, 0, 0], BIPED_J.ANKLE_R_PITCH, 0, [0, 0, 0], null);
  addBody(22, 21, [0, 0, 0], [0, 0, -1], BIPED_J.ANKLE_R_ROLL, mFoot * 0.78, [0, -ankleH * 0.55, footComZ], footI);
  addBody(23, 22, [0, toeOffY, toeOffZ], [-1, 0, 0], BIPED_J.TOE_R_PITCH, mFoot * 0.22, [0, -0.008, 0.030], toeI);

  // Bodies 24..32: Left Arm
  addBody(24, 6,  [clavRootX, clavUpY, clavBackZ], [0, 0, 1], BIPED_J.CLAVICLE_L_ELEV, 0, [0, 0, 0], null);
  addBody(25, 24, [0, 0, 0], [0, -1, 0], BIPED_J.CLAVICLE_L_PROTRACT, mClav, [clavLen * 0.5, 0, 0], boxInertia(mClav, clavLen, 0.04, 0.04));
  addBody(26, 25, [clavLen, 0, 0], [-1, 0, 0], BIPED_J.SHOULDER_L_PITCH, 0, [0, 0, 0], null);
  addBody(27, 26, [0, 0, 0], [0, 0, 1], BIPED_J.SHOULDER_L_ROLL, 0, [0, 0, 0], null);
  addBody(28, 27, [0, 0, 0], [0, 1, 0], BIPED_J.SHOULDER_L_YAW, mUpperArm, [0, uArmComY, uArmComZ], uArmI);
  addBody(29, 28, [0, -upperArmL, 0], [-1, 0, 0], BIPED_J.ELBOW_L, mForeArm * 0.45, [0, -foreArmL * 0.24, 0], fArmI1);
  addBody(30, 29, [0, 0, 0], [0, 1, 0], BIPED_J.FOREARM_L_TWIST, mForeArm * 0.55, [0, -foreArmL * 0.635, 0], fArmI2);
  addBody(31, 30, [0, -foreArmL, 0], [0, 0, -1], BIPED_J.WRIST_L_PITCH, 0, [0, 0, 0], null);
  addBody(32, 31, [0, 0, 0], [-1, 0, 0], BIPED_J.WRIST_L_ROLL, mHand, [0, handComY, 0], handI);

  // Bodies 33..41: Right Arm (strict bilateral mirror!)
  addBody(33, 6,  [-clavRootX, clavUpY, clavBackZ], [0, 0, -1], BIPED_J.CLAVICLE_R_ELEV, 0, [0, 0, 0], null);
  addBody(34, 33, [0, 0, 0], [0, 1, 0], BIPED_J.CLAVICLE_R_PROTRACT, mClav, [-clavLen * 0.5, 0, 0], boxInertia(mClav, clavLen, 0.04, 0.04));
  addBody(35, 34, [-clavLen, 0, 0], [-1, 0, 0], BIPED_J.SHOULDER_R_PITCH, 0, [0, 0, 0], null);
  addBody(36, 35, [0, 0, 0], [0, 0, -1], BIPED_J.SHOULDER_R_ROLL, 0, [0, 0, 0], null);
  addBody(37, 36, [0, 0, 0], [0, -1, 0], BIPED_J.SHOULDER_R_YAW, mUpperArm, [0, uArmComY, uArmComZ], uArmI);
  addBody(38, 37, [0, -upperArmL, 0], [-1, 0, 0], BIPED_J.ELBOW_R, mForeArm * 0.45, [0, -foreArmL * 0.24, 0], fArmI1);
  addBody(39, 38, [0, 0, 0], [0, -1, 0], BIPED_J.FOREARM_R_TWIST, mForeArm * 0.55, [0, -foreArmL * 0.635, 0], fArmI2);
  addBody(40, 39, [0, -foreArmL, 0], [0, 0, 1], BIPED_J.WRIST_R_PITCH, 0, [0, 0, 0], null);
  addBody(41, 40, [0, 0, 0], [-1, 0, 0], BIPED_J.WRIST_R_ROLL, mHand, [0, handComY, 0], handI);

  // ============================================================================
  // UNIFIED ANATOMICAL FLESH GEOMETRY + SOFT COMPRESSIBLE CLOTHING SHELL
  // ONE exact bare-flesh capsule radius `r` for BOTH ground/obstacle contacts AND self-collision!
  // Clothed regions (pelvis doublet, glute peplum, puffy 1550s breeches) carry a physical soft-fabric
  // thickness `cloth` (kCloth = 650 N/m) that deflects swinging arms outside loose wool while compressing
  // naturally flat onto bare flesh `r` under heavy load (floor contact / get-up brace — ZERO mode hacks!).
  // ============================================================================
  const CAPS = {
    PELVIS: 0, GLUTE_L: 1, GLUTE_R: 2, ABDOMEN: 3, THORAX_L: 4, THORAX_R: 5, HEAD: 6,
    THIGH_L: 7, THIGH_R: 8, SHIN_L: 9, SHIN_R: 10, FOOT_L: 11, FOOT_R: 12,
    UARM_L: 13, UARM_R: 14, FARM_L: 15, FARM_R: 16, HAND_L: 17, HAND_R: 18,
    HAM_L: 19, HAM_R: 20, CALF_L: 21, CALF_R: 22,
  };
  const capsules = [
    { bodyIdx: BIPED_BODY.PELVIS,     ax: -hipHalfX * 0.72, ay: -0.010, az: -0.008, bx: hipHalfX * 0.72, by: -0.010, bz: -0.008, r: 0.104 * sW, cloth: 0.026 * sW, h: 0.032 },
    { bodyIdx: BIPED_BODY.PELVIS,     ax:  0.080 * sW,      ay: -0.032, az: -0.048, bx:  0.080 * sW,     by: -0.032, bz: -0.048, r: 0.088 * sW, cloth: 0.034 * sW, h: 0.036 },
    { bodyIdx: BIPED_BODY.PELVIS,     ax: -0.080 * sW,      ay: -0.032, az: -0.048, bx: -0.080 * sW,     by: -0.032, bz: -0.048, r: 0.088 * sW, cloth: 0.034 * sW, h: 0.036 },
    { bodyIdx: BIPED_BODY.LUMBAR,     ax:  0.000,           ay:  0.010, az:  0.020, bx:  0.000,          by: lumbarLen * 0.92, bz: 0.022, r: 0.108 * sW, cloth: 0.014 * sW, h: 0.038 },
    // Paired ribcage capsules (chest depth -105..+125 mm + flush scapulae = ~290-315 mm matching GLB!)
    { bodyIdx: BIPED_BODY.THORAX,     ax:  0.056 * sW,      ay:  0.025, az:  0.010, bx:  0.056 * sW,     by: thoraxLen * 0.84, bz: 0.010, r: 0.106 * sW, h: 0.022 },
    { bodyIdx: BIPED_BODY.THORAX,     ax: -0.056 * sW,      ay:  0.025, az:  0.010, bx: -0.056 * sW,     by: thoraxLen * 0.84, bz: 0.010, r: 0.106 * sW, h: 0.022 },
    { bodyIdx: BIPED_BODY.HEAD,       ax:  0.000,           ay: neckLen + 0.068, az: 0.008, bx: 0.000,   by: neckLen + 0.068, bz: 0.008, r: 0.098, h: 0.005 },
    { bodyIdx: BIPED_BODY.THIGH_L,    ax:  0.000,           ay: -thighLen * 0.18, az: 0.000, bx: 0.000,  by: -thighLen * 0.92, bz: 0.010, r: 0.076 * sW, cloth: 0.044 * sW, h: 0.028 },
    { bodyIdx: BIPED_BODY.THIGH_R,    ax:  0.000,           ay: -thighLen * 0.18, az: 0.000, bx: 0.000,  by: -thighLen * 0.92, bz: 0.010, r: 0.076 * sW, cloth: 0.044 * sW, h: 0.028 },
    { bodyIdx: BIPED_BODY.SHIN_L,     ax:  0.000,           ay: -shinLen * 0.14,  az: 0.000, bx: 0.000,  by: -shinLen * 0.88,  bz: 0.000, r: 0.048 * sW, h: 0.016 },
    { bodyIdx: BIPED_BODY.SHIN_R,     ax:  0.000,           ay: -shinLen * 0.14,  az: 0.000, bx: 0.000,  by: -shinLen * 0.88,  bz: 0.000, r: 0.048 * sW, h: 0.016 },
    { bodyIdx: BIPED_BODY.FOOT_L,     ax:  0.000,           ay: -ankleH + 0.035,  az: -0.045, bx: 0.000, by: -ankleH + 0.035,  bz: footFwd + 0.015, r: 0.034, h: 0.008 },
    { bodyIdx: BIPED_BODY.FOOT_R,     ax:  0.000,           ay: -ankleH + 0.035,  az: -0.045, bx: 0.000, by: -ankleH + 0.035,  bz: footFwd + 0.015, r: 0.034, h: 0.008 },
    { bodyIdx: BIPED_BODY.UPPERARM_L, ax:  0.000,           ay: -upperArmL * 0.42, az: 0.000, bx: 0.000, by: -upperArmL * 0.96, bz: 0.000, r: 0.044 * sW, h: 0.012 },
    { bodyIdx: BIPED_BODY.UPPERARM_R, ax:  0.000,           ay: -upperArmL * 0.42, az: 0.000, bx: 0.000, by: -upperArmL * 0.96, bz: 0.000, r: 0.044 * sW, h: 0.012 },
    { bodyIdx: BIPED_BODY.FOREARM_L,  ax:  0.000,           ay: -foreArmL * 0.12,  az: 0.000, bx: 0.000, by: -foreArmL * 0.92,  bz: 0.000, r: 0.037 * sW, h: 0.009 },
    { bodyIdx: BIPED_BODY.FOREARM_R,  ax:  0.000,           ay: -foreArmL * 0.12,  az: 0.000, bx: 0.000, by: -foreArmL * 0.92,  bz: 0.000, r: 0.037 * sW, h: 0.009 },
    { bodyIdx: BIPED_BODY.HAND_L,     ax:  0.000,           ay: -0.020,            az: 0.000, bx: 0.000, by: -handLen * 0.78,   bz: 0.000, r: 0.028, h: 0.006 },
    { bodyIdx: BIPED_BODY.HAND_R,     ax:  0.000,           ay: -0.020,            az: 0.000, bx: 0.000, by: -handLen * 0.78,   bz: 0.000, r: 0.028, h: 0.006 },
    // Posterior hamstring & gastrocnemius calf bellies (smooth soft-tissue seat cushion past 125 deg knee!)
    { bodyIdx: BIPED_BODY.THIGH_L,    ax:  0.000,           ay: -thighLen * 0.22, az: -0.022, bx: 0.000, by: -thighLen * 0.52, bz: -0.022, r: 0.068 * sW, h: 0.028 },
    { bodyIdx: BIPED_BODY.THIGH_R,    ax:  0.000,           ay: -thighLen * 0.22, az: -0.022, bx: 0.000, by: -thighLen * 0.52, bz: -0.022, r: 0.068 * sW, h: 0.028 },
    { bodyIdx: BIPED_BODY.SHIN_L,     ax:  0.000,           ay: -shinLen * 0.42,  az: -0.020, bx: 0.000, by: -shinLen * 0.72,  bz: -0.020, r: 0.056 * sW, h: 0.020 },
    { bodyIdx: BIPED_BODY.SHIN_R,     ax:  0.000,           ay: -shinLen * 0.42,  az: -0.020, bx: 0.000, by: -shinLen * 0.72,  bz: -0.020, r: 0.056 * sW, h: 0.020 },
  ];

  // Build unified environmental ground & obstacle contact manifold DIRECTLY from the same anatomical flesh capsules
  // + anatomical boot sole/dorsum + true heel-of-hand & knuckle palm pads (with two-layer flesh compliance ks, kb, hs!).
  const mScale = totalMass / 76.0;
  const contacts = [];
  const pushCt = (bodyIdx, name, lx, ly, lz, radius, kind, { isFoot = false, isToe = false, isHeel = false, isPalm = false, side = 0, patchDiv = 1 } = {}) => {
    let ks, kb, hs, cn, kt, ctD;
    if (kind === 'foot') {
      ks = 100000 * mScale; kb = 2.0e6 * mScale; hs = 0.004; cn = 2400 * mScale; kt = 60000 * mScale; ctD = 1400 * mScale;
    } else if (kind === 'toe') {
      ks = 42000 * mScale;  kb = 9.0e5 * mScale; hs = 0.004; cn = 1100 * mScale; kt = 28000 * mScale; ctD = 700 * mScale;
    } else if (kind === 'hand') {
      ks = 22000 * mScale;  kb = 8.0e5 * mScale; hs = 0.008; cn = 800 * mScale;  kt = 16000 * mScale; ctD = 480 * mScale;
    } else if (kind === 'limb') {
      ks = 22000 * mScale;  kb = 6.0e5 * mScale; hs = 0.016; cn = 820 * mScale;  kt = 14000 * mScale; ctD = 460 * mScale;
    } else if (kind === 'head') {
      ks = 32000 * mScale;  kb = 1.4e6 * mScale; hs = 0.004; cn = 950 * mScale;  kt = 16000 * mScale; ctD = 500 * mScale;
    } else {
      // Trunk/pelvis/glute/abdomen soft flesh-over-bone two-layer compliance
      ks = 15000 * mScale;  kb = 4.5e5 * mScale; hs = 0.028; cn = 760 * mScale;  kt = 10000 * mScale; ctD = 420 * mScale;
    }
    const pInv = 1 / Math.max(1, patchDiv);
    const ct = {
      name, bodyIdx, lx, ly, lz, radius, kind,
      isFoot, isToe, isHeel, isPalm, isBrace: kind === 'hand' || kind === 'limb', side,
      kn: ks * pInv, ks: ks * pInv, kb: kb * pInv, hs,
      cn: cn * Math.sqrt(pInv), kt: kt * pInv, ctD: ctD * Math.sqrt(pInv),
    };
    contacts.push(ct);
    bodies[bodyIdx].contacts.push(ct);
  };
  const addCapGround = (capIdx, baseName, kind, nPts = 2, side = 0) => {
    const c = capsules[capIdx];
    const pDiv = nPts >= 3 ? 2.0 : (nPts === 2 ? 1.5 : 1.0);
    for (let k = 0; k < nPts; k++) {
      const f = nPts === 1 ? 0.5 : k / (nPts - 1);
      pushCt(
        c.bodyIdx, `${baseName}_${k}`,
        c.ax + (c.bx - c.ax) * f, c.ay + (c.by - c.ay) * f, c.az + (c.bz - c.az) * f,
        c.r, kind, { side, patchDiv: pDiv },
      );
    }
  };

  // Unified trunk, glute, abdomen, ribcage, clavicle & skull ground contacts (ZERO 11 cm proud mid-line chest ball!)
  addCapGround(CAPS.PELVIS,   'pelvis',   'trunk', 2, 0);
  addCapGround(CAPS.GLUTE_L,  'glute_l',  'trunk', 1, 1);
  addCapGround(CAPS.GLUTE_R,  'glute_r',  'trunk', 1, -1);
  addCapGround(CAPS.ABDOMEN,  'abdomen',  'trunk', 2, 0);
  addCapGround(CAPS.THORAX_L, 'thorax_l', 'trunk', 2, 1);
  addCapGround(CAPS.THORAX_R, 'thorax_r', 'trunk', 2, -1);
  // Posterior scapular & clavicular shoulder caps aligned flush with ribcage & pelvis when lying supine!
  pushCt(BIPED_BODY.CLAVICLE_L, 'sh_col_l',  clavLen * 0.92, 0, 0, 0.078 * sW, 'trunk', { side:  1 });
  pushCt(BIPED_BODY.CLAVICLE_R, 'sh_col_r', -clavLen * 0.92, 0, 0, 0.078 * sW, 'trunk', { side: -1 });
  addCapGround(CAPS.HEAD, 'head', 'head', 1, 0);

  // Continuous limb ground contacts derived directly from THIGH, SHIN, UPPERARM, FOREARM capsules (endpoint + midpoint!)
  addCapGround(CAPS.THIGH_L, 'thigh_l', 'limb', 3,  1);
  addCapGround(CAPS.THIGH_R, 'thigh_r', 'limb', 3, -1);
  addCapGround(CAPS.SHIN_L,  'shin_l',  'limb', 3,  1);
  addCapGround(CAPS.SHIN_R,  'shin_r',  'limb', 3, -1);
  addCapGround(CAPS.UARM_L,  'uarm_l',  'limb', 2,  1);
  addCapGround(CAPS.UARM_R,  'uarm_r',  'limb', 2, -1);
  addCapGround(CAPS.FARM_L,  'farm_l',  'limb', 3,  1);
  addCapGround(CAPS.FARM_R,  'farm_r',  'limb', 3, -1);

  // Anatomical boot sole (4 corners + 2 toe pads) + dorsal boot pad for kneeling/crawling!
  const soleY = -ankleH + 0.020;
  for (const [bFoot, bToe, s, tag] of [
    [BIPED_BODY.FOOT_L, BIPED_BODY.TOE_L,  1, 'l'],
    [BIPED_BODY.FOOT_R, BIPED_BODY.TOE_R, -1, 'r'],
  ]) {
    pushCt(bFoot, `heel_${tag}_in`,  -0.028 * s, soleY, -0.055,         0.020, 'foot', { isFoot: true, isHeel: true, side: s });
    pushCt(bFoot, `heel_${tag}_out`,  0.032 * s, soleY, -0.055,         0.020, 'foot', { isFoot: true, isHeel: true, side: s });
    pushCt(bFoot, `ball_${tag}_in`,  -0.034 * s, soleY, footFwd + 0.018, 0.020, 'foot', { isFoot: true, side: s });
    pushCt(bFoot, `ball_${tag}_out`,  0.038 * s, soleY, footFwd + 0.008, 0.020, 'foot', { isFoot: true, side: s });
    pushCt(bFoot, `dorsum_${tag}`,    0.000, -ankleH * 0.35, footFwd * 0.45, 0.038, 'limb', { side: s });
    pushCt(bToe,  `toe_${tag}_in`,   -0.022 * s, -0.012, 0.044,         0.020, 'toe',  { isFoot: true, isToe: true, side: s });
    pushCt(bToe,  `toe_${tag}_out`,   0.024 * s, -0.012, 0.038,         0.020, 'toe',  { isFoot: true, isToe: true, side: s });
  }

  // Anatomical hand pads: TRUE heel-of-hand + metacarpal/knuckle palm (`isPalm: true`) vs fingertips (`isPalm: false`!)
  for (const [bHand, s, tag] of [[BIPED_BODY.HAND_L, 1, 'l'], [BIPED_BODY.HAND_R, -1, 'r']]) {
    pushCt(bHand, `palm_heel_${tag}`,    0.0, -handLen * 0.22, 0.012, 0.030, 'hand', { isPalm: true, side: s, patchDiv: 1.5 });
    pushCt(bHand, `palm_knuckle_${tag}`, 0.0, -handLen * 0.56, 0.008, 0.030, 'hand', { isPalm: true, side: s, patchDiv: 1.5 });
    pushCt(bHand, `fingers_${tag}`,      0.0, -handLen * 0.90, 0.000, 0.022, 'hand', { isPalm: false, side: s, patchDiv: 1.5 });
  }

  // 61 Body-on-Body Self-Collision Pairs (flags: bit 0 = arm-on-trunk/hip metric; smooth continuous calf-hamstring seat!)
  const rawPairs = [
    // Arm on clothed trunk/hips/buttocks (26 pairs: smooth strictly-dissipative clothed-flesh repulsion, exact Newton 3rd law!)
    [CAPS.UARM_L, CAPS.PELVIS, 4000, 60, 0.4, 1], [CAPS.UARM_L, CAPS.ABDOMEN, 4000, 60, 0.4, 1], [CAPS.UARM_L, CAPS.THORAX_L, 4000, 60, 0.4, 1],
    [CAPS.UARM_R, CAPS.PELVIS, 4000, 60, 0.4, 1], [CAPS.UARM_R, CAPS.ABDOMEN, 4000, 60, 0.4, 1], [CAPS.UARM_R, CAPS.THORAX_R, 4000, 60, 0.4, 1],
    [CAPS.FARM_L, CAPS.PELVIS, 4000, 60, 0.4, 1], [CAPS.FARM_L, CAPS.GLUTE_L, 4000, 60, 0.4, 1], [CAPS.FARM_L, CAPS.ABDOMEN, 4000, 60, 0.4, 1], [CAPS.FARM_L, CAPS.THORAX_L, 4000, 60, 0.4, 1], [CAPS.FARM_L, CAPS.THORAX_R, 4000, 60, 0.4, 1],
    [CAPS.FARM_R, CAPS.PELVIS, 4000, 60, 0.4, 1], [CAPS.FARM_R, CAPS.GLUTE_R, 4000, 60, 0.4, 1], [CAPS.FARM_R, CAPS.ABDOMEN, 4000, 60, 0.4, 1], [CAPS.FARM_R, CAPS.THORAX_R, 4000, 60, 0.4, 1], [CAPS.FARM_R, CAPS.THORAX_L, 4000, 60, 0.4, 1],
    [CAPS.HAND_L, CAPS.PELVIS, 4000, 60, 0.4, 1], [CAPS.HAND_L, CAPS.GLUTE_L, 4000, 60, 0.4, 1], [CAPS.HAND_L, CAPS.ABDOMEN, 4000, 60, 0.4, 1], [CAPS.HAND_L, CAPS.THORAX_L, 4000, 60, 0.4, 1], [CAPS.HAND_L, CAPS.THORAX_R, 4000, 60, 0.4, 1],
    [CAPS.HAND_R, CAPS.PELVIS, 4000, 60, 0.4, 1], [CAPS.HAND_R, CAPS.GLUTE_R, 4000, 60, 0.4, 1], [CAPS.HAND_R, CAPS.ABDOMEN, 4000, 60, 0.4, 1], [CAPS.HAND_R, CAPS.THORAX_R, 4000, 60, 0.4, 1], [CAPS.HAND_R, CAPS.THORAX_L, 4000, 60, 0.4, 1],
    // Arm on clothed breeches/thigh & leg brace (10 pairs: prevents arm-through-breeches clipping AND lets hands push off thighs in get-up!)
    [CAPS.HAND_L, CAPS.THIGH_L, 8000, 90, 0.6, 1], [CAPS.FARM_L, CAPS.THIGH_L, 8000, 90, 0.6, 1],
    [CAPS.HAND_R, CAPS.THIGH_R, 8000, 90, 0.6, 1], [CAPS.FARM_R, CAPS.THIGH_R, 8000, 90, 0.6, 1],
    [CAPS.HAND_L, CAPS.THIGH_R, 8000, 90, 0.6, 0], [CAPS.HAND_R, CAPS.THIGH_L, 8000, 90, 0.6, 0],
    [CAPS.HAND_L, CAPS.SHIN_L,  8000, 90, 0.6, 0], [CAPS.HAND_L, CAPS.SHIN_R,  8000, 90, 0.6, 0],
    [CAPS.HAND_R, CAPS.SHIN_R,  8000, 90, 0.6, 0], [CAPS.HAND_R, CAPS.SHIN_L,  8000, 90, 0.6, 0],
    // Arm on arm & head (10 pairs)
    [CAPS.HAND_L, CAPS.HAND_R, 3000, 40, 0.5, 0], [CAPS.HAND_L, CAPS.FARM_R, 3000, 40, 0.5, 0],
    [CAPS.HAND_R, CAPS.FARM_L, 3000, 40, 0.5, 0], [CAPS.FARM_L, CAPS.FARM_R, 3000, 40, 0.5, 0],
    [CAPS.HAND_L, CAPS.UARM_R, 3000, 40, 0.5, 0], [CAPS.HAND_R, CAPS.UARM_L, 3000, 40, 0.5, 0],
    [CAPS.HAND_L, CAPS.HEAD,   3000, 40, 0.5, 0], [CAPS.FARM_L, CAPS.HEAD,   3000, 40, 0.5, 0],
    [CAPS.HAND_R, CAPS.HEAD,   3000, 40, 0.5, 0], [CAPS.FARM_R, CAPS.HEAD,   3000, 40, 0.5, 0],
    // Leg on leg (7 pairs)
    [CAPS.THIGH_L, CAPS.THIGH_R, 8000, 120, 0.4, 0], [CAPS.SHIN_L, CAPS.SHIN_R, 8000, 120, 0.4, 0],
    [CAPS.FOOT_L,  CAPS.FOOT_R,  8000, 120, 0.4, 0], [CAPS.FOOT_L, CAPS.SHIN_R, 8000, 120, 0.4, 0],
    [CAPS.FOOT_R,  CAPS.SHIN_L,  8000, 120, 0.4, 0], [CAPS.SHIN_L, CAPS.THIGH_R, 8000, 120, 0.4, 0],
    [CAPS.SHIN_R,  CAPS.THIGH_L, 8000, 120, 0.4, 0],
    // Thigh on trunk (4 pairs)
    [CAPS.THIGH_L, CAPS.ABDOMEN, 6000, 150, 0.4, 0], [CAPS.THIGH_L, CAPS.THORAX_L, 6000, 150, 0.4, 0],
    [CAPS.THIGH_R, CAPS.ABDOMEN, 6000, 150, 0.4, 0], [CAPS.THIGH_R, CAPS.THORAX_R, 6000, 150, 0.4, 0],
    // Seat: continuous posterior calf-on-hamstring cushion & heel-on-buttock stop (4 pairs)
    [CAPS.CALF_L, CAPS.HAM_L,   10000, 220, 0.6, 0], [CAPS.CALF_R, CAPS.HAM_R,   10000, 220, 0.6, 0],
    [CAPS.FOOT_L, CAPS.GLUTE_L,  9000, 200, 0.6, 0], [CAPS.FOOT_R, CAPS.GLUTE_R,  9000, 200, 0.6, 0],
  ];

  const NP = rawPairs.length;
  const pairA = new Uint8Array(NP);
  const pairB = new Uint8Array(NP);
  const pairK = new Float64Array(NP);
  const pairKb = new Float64Array(NP);
  const pairC = new Float64Array(NP);
  const pairMu = new Float64Array(NP);
  const pairH = new Float64Array(NP);
  const pairCloth = new Float64Array(NP);
  const pairKCloth = new Float64Array(NP);
  const pairSlop = new Float64Array(NP);
  const pairFlags = new Uint8Array(NP);
  for (let p = 0; p < NP; p++) {
    const [iA, iB, kNom, cNom, mu, flags] = rawPairs[p];
    pairA[p] = iA;
    pairB[p] = iB;
    pairK[p] = kNom * mScale;
    pairKb[p] = kNom * 22.0 * mScale; // smooth bounded quadratic two-layer tissue ramp (ZERO 25x singularity!)
    pairC[p] = cNom * mScale;
    pairMu[p] = mu;
    pairH[p] = Math.max(0.010, capsules[iA].h + capsules[iB].h);
    // Compressible outer wool/breeches cloth shell ONLY on clothed arm-on-body pairs (compresses flat under heavy load!)
    const clothThick = (flags & 1) !== 0 ? ((capsules[iA].cloth || 0) + (capsules[iB].cloth || 0)) : 0;
    pairCloth[p] = clothThick;
    pairKCloth[p] = clothThick > 0 ? (220 * mScale) : 0;
    pairFlags[p] = flags;
  }

  const selfCollision = Object.freeze({
    capsules: Object.freeze(capsules),
    count: NP,
    pairA, pairB, pairK, pairKb, pairC, pairMu, pairH, pairCloth, pairKCloth, pairSlop, pairFlags,
  });

  const model = {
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
    selfCollision,
    specs: BIPED_JOINT_SPECS,
  };

  // Measure neutral rest-pose capsule overlap offline and store as pairSlop[p] so neutral pose yields EXACTLY 0 N!
  const tmpSt = createBipedTorqueState(model, { x: 0, z: 0, yaw: 0 });
  refreshCapsuleWorld(tmpSt);
  const cw = tmpSt.capWorld;
  for (let p = 0; p < NP; p++) {
    const iA = pairA[p], iB = pairB[p];
    const oA = iA * 6, oB = iB * 6;
    closestPtSegmentSegment(
      cw[oA], cw[oA + 1], cw[oA + 2], cw[oA + 3], cw[oA + 4], cw[oA + 5],
      cw[oB], cw[oB + 1], cw[oB + 2], cw[oB + 3], cw[oB + 4], cw[oB + 5],
      segScratch,
    );
    const dRest = Math.hypot(segScratch[3] - segScratch[0], segScratch[4] - segScratch[1], segScratch[5] - segScratch[2]);
    const rSum = capsules[iA].r + capsules[iB].r + pairCloth[p];
    pairSlop[p] = dRest < rSum ? (rSum - dRest + 0.002) : 0;
  }

  Object.freeze(model);
  modelCache.set(cacheKey, model);
  return model;
}

/**
 * Create a mutable floating-base 47-DOF articulated humanoid simulation state + pre-allocated ABA workspace.
 */
export function createBipedTorqueState(model, { x = 0, y = null, z = 0, yaw = 0 } = {}) {
  const N = BIPED_NUM_BODIES;
  const NC = model.contacts.length;
  const NCAP = model.selfCollision.capsules.length;
  const st = {
    model,
    pos: new Float64Array(3),
    quat: new Float64Array(4),
    v0: new Float64Array(6),
    q: new Float64Array(BIPED_NUM_JOINTS),
    qd: new Float64Array(BIPED_NUM_JOINTS),
    qdd: new Float64Array(BIPED_NUM_JOINTS),
    tau: new Float64Array(BIPED_NUM_JOINTS),
    // Agonist/antagonist first-order biological muscle activation states [0..1]
    actPos: new Float64Array(BIPED_NUM_JOINTS),
    actNeg: new Float64Array(BIPED_NUM_JOINTS),
    R_w: new Float64Array(N * 9),
    p_w: new Float64Array(N * 3),
    v: new Float64Array(N * 6),
    a: new Float64Array(N * 6),
    R_ip: new Float64Array(N * 9),
    c_bias: new Float64Array(N * 6),
    f_ext: new Float64Array(N * 6),
    IA: new Float64Array(N * 36),
    IA_base: new Float64Array(N * 36),
    pA: new Float64Array(N * 6),
    pA_base: new Float64Array(N * 6),
    U: new Float64Array(N * 6),
    D: new Float64Array(N),
    u: new Float64Array(N),
    Ia_tmp: new Float64Array(36),
    pa_tmp: new Float64Array(6),
    // Active-set bounded implicit PD & progressive unilateral ROM scratch arrays (zero heap allocs!)
    _satState: new Int8Array(BIPED_NUM_JOINTS),
    _tauRhsM: new Float64Array(BIPED_NUM_JOINTS),
    _impM: new Float64Array(BIPED_NUM_JOINTS),
    _loM: new Float64Array(BIPED_NUM_JOINTS),
    _hiM: new Float64Array(BIPED_NUM_JOINTS),
    _romRhs: new Float64Array(BIPED_NUM_JOINTS),
    _romImp: new Float64Array(BIPED_NUM_JOINTS),
    _romSign: new Int8Array(BIPED_NUM_JOINTS),
    _passRhs: new Float64Array(BIPED_NUM_JOINTS),
    _passImp: new Float64Array(BIPED_NUM_JOINTS),
    // Exact O(N) ABA inverse-mass scratch for strictly-dissipative coupled self-collision
    _IA_sc: new Float64Array(N * 36),
    _U_sc: new Float64Array(N * 6),
    _D_sc: new Float64Array(N),
    _L0_sc: new Float64Array(36),
    _pA_sc: new Float64Array(N * 6),
    _u_sc: new Float64Array(N),
    _a_sc: new Float64Array(N * 6),
    // Rolling-safe tangential spring deflection (zero fake rolling drag!) for ground AND obstacles
    contactStuck: new Uint8Array(NC),
    contactDefl: new Float64Array(NC * 3),
    obsStuck: new Uint8Array(NC),
    obsDefl: new Float64Array(NC * 3),
    // Unified active-set contact table (ground + obstacles in ONE solver loop!)
    _acCap: NC + 24,
    _acBody: new Uint8Array(NC + 24),
    _acCtIdx: new Int16Array(NC + 24),
    _acIsObs: new Uint8Array(NC + 24),
    _acMode: new Uint8Array(NC + 24),       // 0 = released, 1 = stick, 2 = slide
    _acSlideLim: new Float64Array(NC + 24),
    _acSlideDenom: new Float64Array(NC + 24),
    _acLx: new Float64Array(NC + 24), _acLy: new Float64Array(NC + 24), _acLz: new Float64Array(NC + 24),
    _acNx: new Float64Array(NC + 24), _acNy: new Float64Array(NC + 24), _acNz: new Float64Array(NC + 24),
    _acNbx: new Float64Array(NC + 24), _acNby: new Float64Array(NC + 24), _acNbz: new Float64Array(NC + 24),
    _acVwx: new Float64Array(NC + 24), _acVwy: new Float64Array(NC + 24), _acVwz: new Float64Array(NC + 24),
    _acCwx: new Float64Array(NC + 24), _acCwy: new Float64Array(NC + 24), _acCwz: new Float64Array(NC + 24),
    _acDeflx: new Float64Array(NC + 24), _acDefly: new Float64Array(NC + 24), _acDeflz: new Float64Array(NC + 24),
    _acFnRhs: new Float64Array(NC + 24), _acMn: new Float64Array(NC + 24),
    _acFtxRhs: new Float64Array(NC + 24), _acFtyRhs: new Float64Array(NC + 24), _acFtzRhs: new Float64Array(NC + 24),
    _acMt: new Float64Array(NC + 24),
    _acKt: new Float64Array(NC + 24), _acCtD: new Float64Array(NC + 24), _acMu: new Float64Array(NC + 24),
    _acFnPost: new Float64Array(NC + 24),
    // Self-collision world capsule endpoints [ax, ay, az, bx, by, bz] per capsule
    capWorld: new Float64Array(NCAP * 6),
    // Optional real carried-object payload masses (kg) attached to left hand, right hand, or thorax/yoke
    payloadMassL: 0,
    payloadMassR: 0,
    payloadMassThorax: 0,
    // Live physical diagnostics (substep & 20 ms control-tick impulse aggregates + Newtonian violation monitors!)
    footForceL: 0,
    footForceR: 0,
    footImpulseL: 0,
    footImpulseR: 0,
    footPeakForceL: 0,
    footPeakForceR: 0,
    footContactL: false,
    footContactR: false,
    palmContactL: false,
    palmContactR: false,
    nonFootContactForce: 0,
    nonFootPeakForce: 0,
    handContactForce: 0,
    dorsalHandContactForce: 0,
    selfCollisionForce: 0,
    selfCollisionPeakForce: 0,
    armTrunkClipForce: 0,
    armTrunkClipPeakForce: 0,
    maxTensileContactForce: 0,
    maxCoulombExcess: 0,
    maxTauViolation: 0,
    clampCount: 0,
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
  updateBipedKinematics(st);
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
  const qCopy = qInit ? Float64Array.from(qInit) : null;
  st.q.fill(0);
  st.qd.fill(0);
  st.qdd.fill(0);
  st.tau.fill(0);
  st.actPos.fill(0.05);
  st.actNeg.fill(0.05);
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
  st.contactDefl.fill(0);
  st.obsStuck.fill(0);
  st.obsDefl.fill(0);
  st.footForceL = 0; st.footForceR = 0;
  st.heelForceL = 0; st.heelForceR = 0;
  st.ballForceL = 0; st.ballForceR = 0;
  st.toeForceL = 0; st.toeForceR = 0;
  st.footImpulseL = 0; st.footImpulseR = 0;
  st.footPeakForceL = 0; st.footPeakForceR = 0;
  st.footContactL = false; st.footContactR = false;
  st.heelContactL = false; st.heelContactR = false;
  st.forefootContactL = false; st.forefootContactR = false;
  st.palmContactL = false; st.palmContactR = false;
  st.nonFootContactForce = 0; st.nonFootPeakForce = 0;
  st.handContactForce = 0; st.dorsalHandContactForce = 0;
  st.selfCollisionForce = 0; st.selfCollisionPeakForce = 0;
  st.armTrunkClipForce = 0; st.armTrunkClipPeakForce = 0;
  st.maxTensileContactForce = 0;
  st.maxCoulombExcess = 0;
  st.maxTauViolation = 0;
  st.clampCount = 0;
  st.gaitPhase = gaitPhase;
  st.time = 0;
  st.fallen = false;
  st.fallTime = 0;
  st.energyUsedJ = 0;
  st.prevAct.fill(0);
  updateBipedKinematics(st);
  if (y == null) {
    // Exact minimum physical contact clearance across all support pads (0.0 mm initial heel penetration!)
    let minSupportY = Infinity;
    const contacts = m.contacts;
    for (let ci = 0; ci < contacts.length; ci++) {
      const ct = contacts[ci];
      const po = ct.bodyIdx * 3, ro = ct.bodyIdx * 9;
      const wy = st.p_w[po + 1]
        + st.R_w[ro + 3] * ct.lx + st.R_w[ro + 4] * ct.ly + st.R_w[ro + 5] * ct.lz
        - ct.radius;
      if (wy < minSupportY) minSupportY = wy;
    }
    if (Number.isFinite(minSupportY)) {
      st.pos[1] += (groundY + 0.0005) - minSupportY;
      updateBipedKinematics(st);
    }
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

function refreshCapsuleWorld(st) {
  const caps = st.model.selfCollision.capsules;
  const R_w = st.R_w, p_w = st.p_w, cw = st.capWorld;
  for (let i = 0; i < caps.length; i++) {
    const c = caps[i];
    const ro = c.bodyIdx * 9, po = c.bodyIdx * 3, co = i * 6;
    const r0 = R_w[ro + 0], r1 = R_w[ro + 1], r2 = R_w[ro + 2];
    const r3 = R_w[ro + 3], r4 = R_w[ro + 4], r5 = R_w[ro + 5];
    const r6 = R_w[ro + 6], r7 = R_w[ro + 7], r8 = R_w[ro + 8];
    const px = p_w[po + 0], py = p_w[po + 1], pz = p_w[po + 2];
    cw[co + 0] = px + r0 * c.ax + r1 * c.ay + r2 * c.az;
    cw[co + 1] = py + r3 * c.ax + r4 * c.ay + r5 * c.az;
    cw[co + 2] = pz + r6 * c.ax + r7 * c.ay + r8 * c.az;
    cw[co + 3] = px + r0 * c.bx + r1 * c.by + r2 * c.bz;
    cw[co + 4] = py + r3 * c.bx + r4 * c.by + r5 * c.bz;
    cw[co + 5] = pz + r6 * c.bx + r7 * c.by + r8 * c.bz;
  }
}

// Propagate kinematics (world poses, velocities, CoM including carried payloads, foot/hand positions) for all 42 rigid bodies.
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
  let totalMassNow = m.totalMass;
  const accumMassPt = (bi, mass, lcx, lcy, lcz) => {
    const ro = bi * 9, po = bi * 3, vo = bi * 6;
    const wx = p_w[po + 0] + R_w[ro + 0] * lcx + R_w[ro + 1] * lcy + R_w[ro + 2] * lcz;
    const wy = p_w[po + 1] + R_w[ro + 3] * lcx + R_w[ro + 4] * lcy + R_w[ro + 5] * lcz;
    const wz = p_w[po + 2] + R_w[ro + 6] * lcx + R_w[ro + 7] * lcy + R_w[ro + 8] * lcz;
    cx += mass * wx; cy += mass * wy; cz += mass * wz;
    const blx = v[vo + 3] + (v[vo + 1] * lcz - v[vo + 2] * lcy);
    const bly = v[vo + 4] + (v[vo + 2] * lcx - v[vo + 0] * lcz);
    const blz = v[vo + 5] + (v[vo + 0] * lcy - v[vo + 1] * lcx);
    cvx += mass * (R_w[ro + 0] * blx + R_w[ro + 1] * bly + R_w[ro + 2] * blz);
    cvy += mass * (R_w[ro + 3] * blx + R_w[ro + 4] * bly + R_w[ro + 5] * blz);
    cvz += mass * (R_w[ro + 6] * blx + R_w[ro + 7] * bly + R_w[ro + 8] * blz);
  };
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    if (b.mass <= 0) continue;
    accumMassPt(i, b.mass, b.com[0], b.com[1], b.com[2]);
  }
  if (st.payloadMassL > 0) {
    totalMassNow += st.payloadMassL;
    accumMassPt(BIPED_BODY.HAND_L, st.payloadMassL, 0, -m.handLen * 0.55, 0);
  }
  if (st.payloadMassR > 0) {
    totalMassNow += st.payloadMassR;
    accumMassPt(BIPED_BODY.HAND_R, st.payloadMassR, 0, -m.handLen * 0.55, 0);
  }
  if (st.payloadMassThorax > 0) {
    totalMassNow += st.payloadMassThorax;
    accumMassPt(BIPED_BODY.THORAX, st.payloadMassThorax, 0, m.thoraxLen * 0.72, 0.04);
  }

  const invM = 1 / totalMassNow;
  st.comWorld[0] = cx * invM; st.comWorld[1] = cy * invM; st.comWorld[2] = cz * invM;
  st.comVelWorld[0] = cvx * invM; st.comVelWorld[1] = cvy * invM; st.comVelWorld[2] = cvz * invM;

  // Record true skull crown height (matching GLB vertex ~1.75 m M / 1.67 m F), foot sole centers, and hand palm centers
  const headR = BIPED_BODY.HEAD * 9, headP = BIPED_BODY.HEAD * 3, hy = m.neckLen + 0.165;
  st.headHeight = p_w[headP + 1] + R_w[headR + 4] * hy + R_w[headR + 5] * 0.008;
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

// Compute exact world-space linear & angular momentum about CoM (including carried payloads!).
const momI6Tmp = new Float64Array(36);
export function computeBipedMomentum(st) {
  const m = st.model;
  const bodies = m.bodies;
  const R_w = st.R_w, p_w = st.p_w, v = st.v;
  const comX = st.comWorld[0], comY = st.comWorld[1], comZ = st.comWorld[2];
  let px = 0, py = 0, pz = 0;
  let Lx = 0, Ly = 0, Lz = 0;
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    const hasPL = (i === BIPED_BODY.HAND_L && st.payloadMassL > 0)
      || (i === BIPED_BODY.HAND_R && st.payloadMassR > 0)
      || (i === BIPED_BODY.THORAX && st.payloadMassThorax > 0);
    if (b.mass <= 0 && !hasPL) continue;
    const ro = i * 9, po = i * 3, vo = i * 6;
    let I6 = b.I6;
    if (hasPL) {
      momI6Tmp.set(b.I6);
      if (i === BIPED_BODY.HAND_L && st.payloadMassL > 0) {
        const ic = 0.4 * st.payloadMassL * 0.12 * 0.12;
        addSpatialInertiaTo(momI6Tmp, 0, st.payloadMassL, 0, -m.handLen * 0.55, 0, ic, ic, ic);
      } else if (i === BIPED_BODY.HAND_R && st.payloadMassR > 0) {
        const ic = 0.4 * st.payloadMassR * 0.12 * 0.12;
        addSpatialInertiaTo(momI6Tmp, 0, st.payloadMassR, 0, -m.handLen * 0.55, 0, ic, ic, ic);
      } else if (i === BIPED_BODY.THORAX && st.payloadMassThorax > 0) {
        const ic = 0.4 * st.payloadMassThorax * 0.18 * 0.18;
        addSpatialInertiaTo(momI6Tmp, 0, st.payloadMassThorax, 0, m.thoraxLen * 0.72, 0.04, ic, ic, ic);
      }
      I6 = momI6Tmp;
    }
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

function addForceAtWorldPoint(R_w, p_w, f_ext, bi, fwx, fwy, fwz, px, py, pz) {
  const ro = bi * 9, po = bi * 3;
  const dx = px - p_w[po + 0], dy = py - p_w[po + 1], dz = pz - p_w[po + 2];
  const lx = R_w[ro + 0] * dx + R_w[ro + 3] * dy + R_w[ro + 6] * dz;
  const ly = R_w[ro + 1] * dx + R_w[ro + 4] * dy + R_w[ro + 7] * dz;
  const lz = R_w[ro + 2] * dx + R_w[ro + 5] * dy + R_w[ro + 8] * dz;
  addWorldForceToBody(R_w, f_ext, bi, fwx, fwy, fwz, lx, ly, lz);
}

// Lightweight O(N) ABA inverse-mass factorization on pure rigid-body IA_base (called ONLY when self-collision pairs penetrate!).
function factorPureABA(st) {
  const bodies = st.model.bodies, specs = st.model.specs;
  const IA = st._IA_sc, U = st._U_sc, D = st._D_sc, R_ip = st.R_ip, Ia_tmp = st.Ia_tmp;
  IA.set(st.IA_base);
  for (let i = BIPED_NUM_BODIES - 1; i >= 1; i--) {
    const b = bodies[i], p = b.parent, jIdx = b.jointIdx;
    const io = i * 36, vo = i * 6, ro = i * 9;
    const ax = b.axis[0], ay = b.axis[1], az = b.axis[2];
    const u0 = IA[io + 0] * ax + IA[io + 1] * ay + IA[io + 2] * az;
    const u1 = IA[io + 6] * ax + IA[io + 7] * ay + IA[io + 8] * az;
    const u2 = IA[io + 12] * ax + IA[io + 13] * ay + IA[io + 14] * az;
    const u3 = IA[io + 18] * ax + IA[io + 19] * ay + IA[io + 20] * az;
    const u4 = IA[io + 24] * ax + IA[io + 25] * ay + IA[io + 26] * az;
    const u5 = IA[io + 30] * ax + IA[io + 31] * ay + IA[io + 32] * az;
    U[vo + 0] = u0; U[vo + 1] = u1; U[vo + 2] = u2; U[vo + 3] = u3; U[vo + 4] = u4; U[vo + 5] = u5;
    const Di = ax * u0 + ay * u1 + az * u2 + specs[jIdx].arm;
    D[i] = Di;
    const invD = 1 / Di;
    for (let r = 0; r < 6; r++) {
      const ur = U[vo + r] * invD, rr = r * 6;
      for (let c = 0; c < 6; c++) Ia_tmp[rr + c] = IA[io + rr + c] - ur * U[vo + c];
    }
    const e0 = R_ip[ro + 0], e1 = R_ip[ro + 1], e2 = R_ip[ro + 2];
    const e3 = R_ip[ro + 3], e4 = R_ip[ro + 4], e5 = R_ip[ro + 5];
    const e6 = R_ip[ro + 6], e7 = R_ip[ro + 7], e8 = R_ip[ro + 8];
    const ox = b.offset[0], oy = b.offset[1], oz = b.offset[2];
    const pio = p * 36, hasOff = (ox !== 0 || oy !== 0 || oz !== 0);
    for (let col = 0; col < 6; col++) {
      let ma0 = 0, ma1 = 0, ma2 = 0, ml0 = 0, ml1 = 0, ml2 = 0;
      if (col < 3) {
        if (col === 0) { ma0 = e0; ma1 = e3; ma2 = e6; }
        else if (col === 1) { ma0 = e1; ma1 = e4; ma2 = e7; }
        else { ma0 = e2; ma1 = e5; ma2 = e8; }
        if (hasOff) {
          const ea0 = col === 0 ? 1 : 0, ea1 = col === 1 ? 1 : 0, ea2 = col === 2 ? 1 : 0;
          const rx = ea1 * oz - ea2 * oy, ry = ea2 * ox - ea0 * oz, rz = ea0 * oy - ea1 * ox;
          ml0 = e0 * rx + e1 * ry + e2 * rz; ml1 = e3 * rx + e4 * ry + e5 * rz; ml2 = e6 * rx + e7 * ry + e8 * rz;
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
      const flX = e0 * w3 + e3 * w4 + e6 * w5, flY = e1 * w3 + e4 * w4 + e7 * w5, flZ = e2 * w3 + e5 * w4 + e8 * w5;
      if (hasOff) {
        IA[pio + 0 * 6 + col] += (e0 * w0 + e3 * w1 + e6 * w2) + (oy * flZ - oz * flY);
        IA[pio + 1 * 6 + col] += (e1 * w0 + e4 * w1 + e7 * w2) + (oz * flX - ox * flZ);
        IA[pio + 2 * 6 + col] += (e2 * w0 + e5 * w1 + e8 * w2) + (ox * flY - oy * flX);
      } else {
        IA[pio + 0 * 6 + col] += e0 * w0 + e3 * w1 + e6 * w2;
        IA[pio + 1 * 6 + col] += e1 * w0 + e4 * w1 + e7 * w2;
        IA[pio + 2 * 6 + col] += e2 * w0 + e5 * w1 + e8 * w2;
      }
      IA[pio + 3 * 6 + col] += flX; IA[pio + 4 * 6 + col] += flY; IA[pio + 5 * 6 + col] += flZ;
    }
  }
  const L0 = st._L0_sc;
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = IA[i * 6 + j];
      for (let k = 0; k < j; k++) sum -= L0[i * 6 + k] * L0[j * 6 + k];
      L0[i * 6 + j] = i === j ? Math.sqrt(Math.max(sum, 1e-12)) : sum / L0[j * 6 + j];
    }
  }
}

// Exact 47-DOF coupled inverse effective mass w = J * M^-1 * J^T for unit equal-and-opposite impulse (+dir on bB, -dir on bA).
function abaPairInvMass(st, bA, lAx, lAy, lAz, bB, lBx, lBy, lBz, dirX, dirY, dirZ) {
  const bodies = st.model.bodies, R_w = st.R_w, R_ip = st.R_ip;
  const U = st._U_sc, D = st._D_sc, L0 = st._L0_sc;
  const pA = st._pA_sc, u = st._u_sc, a = st._a_sc;
  pA.fill(0);
  addWorldForceToBody(R_w, pA, bB, -dirX, -dirY, -dirZ, lBx, lBy, lBz);
  addWorldForceToBody(R_w, pA, bA, +dirX, +dirY, +dirZ, lAx, lAy, lAz);
  for (let i = BIPED_NUM_BODIES - 1; i >= 1; i--) {
    const b = bodies[i], p = b.parent, vo = i * 6, ro = i * 9;
    const ax = b.axis[0], ay = b.axis[1], az = b.axis[2];
    const ui = -(ax * pA[vo + 0] + ay * pA[vo + 1] + az * pA[vo + 2]);
    u[i] = ui;
    const uOverD = ui / D[i];
    const pa0 = pA[vo + 0] + U[vo + 0] * uOverD;
    const pa1 = pA[vo + 1] + U[vo + 1] * uOverD;
    const pa2 = pA[vo + 2] + U[vo + 2] * uOverD;
    const pa3 = pA[vo + 3] + U[vo + 3] * uOverD;
    const pa4 = pA[vo + 4] + U[vo + 4] * uOverD;
    const pa5 = pA[vo + 5] + U[vo + 5] * uOverD;
    const e0 = R_ip[ro + 0], e1 = R_ip[ro + 1], e2 = R_ip[ro + 2];
    const e3 = R_ip[ro + 3], e4 = R_ip[ro + 4], e5 = R_ip[ro + 5];
    const e6 = R_ip[ro + 6], e7 = R_ip[ro + 7], e8 = R_ip[ro + 8];
    const ox = b.offset[0], oy = b.offset[1], oz = b.offset[2], pvo = p * 6;
    const fpX = e0 * pa3 + e3 * pa4 + e6 * pa5;
    const fpY = e1 * pa3 + e4 * pa4 + e7 * pa5;
    const fpZ = e2 * pa3 + e5 * pa4 + e8 * pa5;
    pA[pvo + 0] += (e0 * pa0 + e3 * pa1 + e6 * pa2) + (oy * fpZ - oz * fpY);
    pA[pvo + 1] += (e1 * pa0 + e4 * pa1 + e7 * pa2) + (oz * fpX - ox * fpZ);
    pA[pvo + 2] += (e2 * pa0 + e5 * pa1 + e8 * pa2) + (ox * fpY - oy * fpX);
    pA[pvo + 3] += fpX; pA[pvo + 4] += fpY; pA[pvo + 5] += fpZ;
  }
  for (let i = 0; i < 6; i++) {
    let sum = -pA[i];
    for (let k = 0; k < i; k++) sum -= L0[i * 6 + k] * cholY[k];
    cholY[i] = sum / L0[i * 6 + i];
  }
  for (let i = 5; i >= 0; i--) {
    let sum = cholY[i];
    for (let k = i + 1; k < 6; k++) sum -= L0[k * 6 + i] * a[k];
    a[i] = sum / L0[i * 6 + i];
  }
  for (let i = 1; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i], p = b.parent, pao = p * 6, cao = i * 6, ro = i * 9;
    const e0 = R_ip[ro + 0], e1 = R_ip[ro + 1], e2 = R_ip[ro + 2];
    const e3 = R_ip[ro + 3], e4 = R_ip[ro + 4], e5 = R_ip[ro + 5];
    const e6 = R_ip[ro + 6], e7 = R_ip[ro + 7], e8 = R_ip[ro + 8];
    const ox = b.offset[0], oy = b.offset[1], oz = b.offset[2];
    const paw0 = a[pao + 0], paw1 = a[pao + 1], paw2 = a[pao + 2];
    const pal0 = a[pao + 3] + (paw1 * oz - paw2 * oy);
    const pal1 = a[pao + 4] + (paw2 * ox - paw0 * oz);
    const pal2 = a[pao + 5] + (paw0 * oy - paw1 * ox);
    const ap0 = e0 * paw0 + e1 * paw1 + e2 * paw2;
    const ap1 = e3 * paw0 + e4 * paw1 + e5 * paw2;
    const ap2 = e6 * paw0 + e7 * paw1 + e8 * paw2;
    const ap3 = e0 * pal0 + e1 * pal1 + e2 * pal2;
    const ap4 = e3 * pal0 + e4 * pal1 + e5 * pal2;
    const ap5 = e6 * pal0 + e7 * pal1 + e8 * pal2;
    const qddj = (u[i] - (U[cao + 0] * ap0 + U[cao + 1] * ap1 + U[cao + 2] * ap2
                        + U[cao + 3] * ap3 + U[cao + 4] * ap4 + U[cao + 5] * ap5)) / D[i];
    a[cao + 0] = ap0 + b.axis[0] * qddj;
    a[cao + 1] = ap1 + b.axis[1] * qddj;
    a[cao + 2] = ap2 + b.axis[2] * qddj;
    a[cao + 3] = ap3; a[cao + 4] = ap4; a[cao + 5] = ap5;
  }
  const aoB = bB * 6, roB = bB * 9;
  const abBx = a[aoB + 3] + (a[aoB + 1] * lBz - a[aoB + 2] * lBy);
  const abBy = a[aoB + 4] + (a[aoB + 2] * lBx - a[aoB + 0] * lBz);
  const abBz = a[aoB + 5] + (a[aoB + 0] * lBy - a[aoB + 1] * lBx);
  const awBx = R_w[roB + 0] * abBx + R_w[roB + 1] * abBy + R_w[roB + 2] * abBz;
  const awBy = R_w[roB + 3] * abBx + R_w[roB + 4] * abBy + R_w[roB + 5] * abBz;
  const awBz = R_w[roB + 6] * abBx + R_w[roB + 7] * abBy + R_w[roB + 8] * abBz;

  const aoA = bA * 6, roA = bA * 9;
  const abAx = a[aoA + 3] + (a[aoA + 1] * lAz - a[aoA + 2] * lAy);
  const abAy = a[aoA + 4] + (a[aoA + 2] * lAx - a[aoA + 0] * lAz);
  const abAz = a[aoA + 5] + (a[aoA + 0] * lAy - a[aoA + 1] * lAx);
  const awAx = R_w[roA + 0] * abAx + R_w[roA + 1] * abAy + R_w[roA + 2] * abAz;
  const awAy = R_w[roA + 3] * abAx + R_w[roA + 4] * abAy + R_w[roA + 5] * abAz;
  const awAz = R_w[roA + 6] * abAx + R_w[roA + 7] * abAy + R_w[roA + 8] * abAz;

  return Math.max(1e-6, (awBx - awAx) * dirX + (awBy - awAy) * dirY + (awBz - awAz) * dirZ);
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
  // Optional training-only strong-to-weak curriculum scalar (strictly 1.0 in live runtime!).
  const strengthScale = env?.strengthScale ?? 1.0;
  const R_w = st.R_w, p_w = st.p_w, v = st.v, a = st.a;
  const R_ip = st.R_ip, c_bias = st.c_bias, f_ext = st.f_ext;
  const IA = st.IA, IA_base = st.IA_base, pA = st.pA, pA_base = st.pA_base;
  const U = st.U, D = st.D, u = st.u;
  const Ia_tmp = st.Ia_tmp, pa_tmp = st.pa_tmp;

  // 1. Forward kinematics & spatial velocities (ABA Pass 1).
  updateBipedKinematics(st);

  // 2. Zero external wrenches & accumulate EXACT gravity + physical carried-payload wrenches + optional external forces.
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

  // Carried-object gravitational wrenches (paired with their exact 6x6 spatial inertias in Step 4!).
  if (st.payloadMassL > 0) {
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.HAND_L, st.payloadMassL * gxW, st.payloadMassL * gyW, st.payloadMassL * gzW, 0, -m.handLen * 0.55, 0);
  }
  if (st.payloadMassR > 0) {
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.HAND_R, st.payloadMassR * gxW, st.payloadMassR * gyW, st.payloadMassR * gzW, 0, -m.handLen * 0.55, 0);
  }
  if (st.payloadMassThorax > 0) {
    addWorldForceToBody(R_w, f_ext, BIPED_BODY.THORAX, st.payloadMassThorax * gxW, st.payloadMassThorax * gyW, st.payloadMassThorax * gzW, 0, m.thoraxLen * 0.72, 0.04);
  }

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

  // 2b. Initialize ABA physical inertias IA_base (body + carried payloads) & gyroscopic bias before adding contact impedances.
  //     Doing this BEFORE contacts lets us accumulate X^T (dt*C + dt^2*K) X directly into IA_base without corrupting v x* (I v)!
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    const io = i * 36;
    const I6 = b.I6;
    for (let k = 0; k < 36; k++) IA_base[io + k] = I6[k];
  }
  if (st.payloadMassL > 0) {
    const ic = 0.4 * st.payloadMassL * 0.12 * 0.12;
    addSpatialInertiaTo(IA_base, BIPED_BODY.HAND_L * 36, st.payloadMassL, 0, -m.handLen * 0.55, 0, ic, ic, ic);
  }
  if (st.payloadMassR > 0) {
    const ic = 0.4 * st.payloadMassR * 0.12 * 0.12;
    addSpatialInertiaTo(IA_base, BIPED_BODY.HAND_R * 36, st.payloadMassR, 0, -m.handLen * 0.55, 0, ic, ic, ic);
  }
  if (st.payloadMassThorax > 0) {
    const ic = 0.4 * st.payloadMassThorax * 0.18 * 0.18;
    addSpatialInertiaTo(IA_base, BIPED_BODY.THORAX * 36, st.payloadMassThorax, 0, m.thoraxLen * 0.72, 0.04, ic, ic, ic);
  }

  // Compute physical gyroscopic bias v_i x* (I_phys_i * v_i) into pA_base BEFORE adding virtual contact impedance to IA_base!
  for (let i = 0; i < BIPED_NUM_BODIES; i++) {
    const b = bodies[i];
    const vo = i * 6, io = i * 36;
    const hasMass = b.mass > 0
      || (i === BIPED_BODY.HAND_L && st.payloadMassL > 0)
      || (i === BIPED_BODY.HAND_R && st.payloadMassR > 0)
      || (i === BIPED_BODY.THORAX && st.payloadMassThorax > 0);
    if (hasMass) {
      const v0 = v[vo + 0], v1 = v[vo + 1], v2 = v[vo + 2], v3 = v[vo + 3], v4 = v[vo + 4], v5 = v[vo + 5];
      const h0 = IA_base[io + 0] * v0 + IA_base[io + 1] * v1 + IA_base[io + 2] * v2 + IA_base[io + 3] * v3 + IA_base[io + 4] * v4 + IA_base[io + 5] * v5;
      const h1 = IA_base[io + 6] * v0 + IA_base[io + 7] * v1 + IA_base[io + 8] * v2 + IA_base[io + 9] * v3 + IA_base[io + 10] * v4 + IA_base[io + 11] * v5;
      const h2 = IA_base[io + 12] * v0 + IA_base[io + 13] * v1 + IA_base[io + 14] * v2 + IA_base[io + 15] * v3 + IA_base[io + 16] * v4 + IA_base[io + 17] * v5;
      const h3 = IA_base[io + 18] * v0 + IA_base[io + 19] * v1 + IA_base[io + 20] * v2 + IA_base[io + 21] * v3 + IA_base[io + 22] * v4 + IA_base[io + 23] * v5;
      const h4 = IA_base[io + 24] * v0 + IA_base[io + 25] * v1 + IA_base[io + 26] * v2 + IA_base[io + 27] * v3 + IA_base[io + 28] * v4 + IA_base[io + 29] * v5;
      const h5 = IA_base[io + 30] * v0 + IA_base[io + 31] * v1 + IA_base[io + 32] * v2 + IA_base[io + 33] * v3 + IA_base[io + 34] * v4 + IA_base[io + 35] * v5;
      pA_base[vo + 0] = (v1 * h2 - v2 * h1) + (v4 * h5 - v5 * h4);
      pA_base[vo + 1] = (v2 * h0 - v0 * h2) + (v5 * h3 - v3 * h5);
      pA_base[vo + 2] = (v0 * h1 - v1 * h0) + (v3 * h4 - v4 * h3);
      pA_base[vo + 3] = (v1 * h5 - v2 * h4);
      pA_base[vo + 4] = (v2 * h3 - v0 * h5);
      pA_base[vo + 5] = (v0 * h4 - v1 * h3);
    } else {
      for (let k = 0; k < 6; k++) pA_base[vo + k] = 0;
    }
  }

  // 2c. STRICTLY-DISSIPATIVE 61-PAIR COUPLED SELF-COLLISION (Exact 47-DOF ABA Effective Mass + Newton's 3rd Law!)
  //     Smooth bounded two-layer flesh pressure + exact coupled m_eff = (J M^-1 J^T)^-1 guarantees ΔE <= 0 at 200 Hz!
  refreshCapsuleWorld(st);
  const sc = m.selfCollision;
  const caps = sc.capsules, cw = st.capWorld;
  const pairA = sc.pairA, pairB = sc.pairB, pairK = sc.pairK, pairKb = sc.pairKb, pairC = sc.pairC;
  const pairMu = sc.pairMu, pairH = sc.pairH, pairCloth = sc.pairCloth, pairKCloth = sc.pairKCloth;
  const pairSlop = sc.pairSlop, pairFlags = sc.pairFlags;
  let selfColSum = 0, armClipSum = 0, scFactored = false;

  for (let p = 0; p < sc.count; p++) {
    const iA = pairA[p], iB = pairB[p];
    const cA = caps[iA], cB = caps[iB];
    const oA = iA * 6, oB = iB * 6;
    closestPtSegmentSegment(
      cw[oA], cw[oA + 1], cw[oA + 2], cw[oA + 3], cw[oA + 4], cw[oA + 5],
      cw[oB], cw[oB + 1], cw[oB + 2], cw[oB + 3], cw[oB + 4], cw[oB + 5],
      segScratch,
    );
    const cAx = segScratch[0], cAy = segScratch[1], cAz = segScratch[2];
    const cBx = segScratch[3], cBy = segScratch[4], cBz = segScratch[5];
    const dx = cBx - cAx, dy = cBy - cAy, dz = cBz - cAz;
    const clothT = pairCloth[p];
    const rs = cA.r + cB.r + clothT - pairSlop[p];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= rs * rs) continue;

    if (!scFactored) { factorPureABA(st); scFactored = true; }
    const d = Math.sqrt(d2);
    let nx, ny, nz;
    if (d > 1e-8) {
      nx = dx / d; ny = dy / d; nz = dz / d; // A toward B
    } else {
      // Deterministic anatomical separating axis (Pelvis +X / +Z fallback, never random!)
      nx = R_w[0]; ny = R_w[3]; nz = R_w[6];
    }
    const pen = rs - d;
    const px = cAx + nx * (cA.r - 0.5 * Math.min(pen, cA.r));
    const py = cAy + ny * (cA.r - 0.5 * Math.min(pen, cA.r));
    const pz = cAz + nz * (cA.r - 0.5 * Math.min(pen, cA.r));

    const bA = cA.bodyIdx, bB = cB.bodyIdx;
    const roA = bA * 9, poA = bA * 3, voA = bA * 6;
    const dAx = px - p_w[poA + 0], dAy = py - p_w[poA + 1], dAz = pz - p_w[poA + 2];
    const lAx = R_w[roA + 0] * dAx + R_w[roA + 3] * dAy + R_w[roA + 6] * dAz;
    const lAy = R_w[roA + 1] * dAx + R_w[roA + 4] * dAy + R_w[roA + 7] * dAz;
    const lAz = R_w[roA + 2] * dAx + R_w[roA + 5] * dAy + R_w[roA + 8] * dAz;
    const vbAx = v[voA + 3] + (v[voA + 1] * lAz - v[voA + 2] * lAy);
    const vbAy = v[voA + 4] + (v[voA + 2] * lAx - v[voA + 0] * lAz);
    const vbAz = v[voA + 5] + (v[voA + 0] * lAy - v[voA + 1] * lAx);
    const vwAx = R_w[roA + 0] * vbAx + R_w[roA + 1] * vbAy + R_w[roA + 2] * vbAz;
    const vwAy = R_w[roA + 3] * vbAx + R_w[roA + 4] * vbAy + R_w[roA + 5] * vbAz;
    const vwAz = R_w[roA + 6] * vbAx + R_w[roA + 7] * vbAy + R_w[roA + 8] * vbAz;

    const roB = bB * 9, poB = bB * 3, voB = bB * 6;
    const dBx = px - p_w[poB + 0], dBy = py - p_w[poB + 1], dBz = pz - p_w[poB + 2];
    const lBx = R_w[roB + 0] * dBx + R_w[roB + 3] * dBy + R_w[roB + 6] * dBz;
    const lBy = R_w[roB + 1] * dBx + R_w[roB + 4] * dBy + R_w[roB + 7] * dBz;
    const lBz = R_w[roB + 2] * dBx + R_w[roB + 5] * dBy + R_w[roB + 8] * dBz;
    const vbBx = v[voB + 3] + (v[voB + 1] * lBz - v[voB + 2] * lBy);
    const vbBy = v[voB + 4] + (v[voB + 2] * lBx - v[voB + 0] * lBz);
    const vbBz = v[voB + 5] + (v[voB + 0] * lBy - v[voB + 1] * lBx);
    const vwBx = R_w[roB + 0] * vbBx + R_w[roB + 1] * vbBy + R_w[roB + 2] * vbBz;
    const vwBy = R_w[roB + 3] * vbBx + R_w[roB + 4] * vbBy + R_w[roB + 5] * vbBz;
    const vwBz = R_w[roB + 6] * vbBx + R_w[roB + 7] * vbBy + R_w[roB + 8] * vbBz;

    const rvx = vwBx - vwAx, rvy = vwBy - vwAy, rvz = vwBz - vwAz;
    const vn = rvx * nx + rvy * ny + rvz * nz;

    // Smooth three-layer tissue pressure: compressible outer cloth (kCloth) -> bare flesh (pairK) -> deep bone (pairKb)
    const hs = pairH[p];
    let fEl, kEff;
    if (clothT > 0 && pen <= clothT) {
      fEl = pairKCloth[p] * pen;
      kEff = pairKCloth[p];
    } else {
      const penFlesh = pen - clothT;
      const penBone = penFlesh > hs ? (penFlesh - hs) : 0;
      fEl = pairKCloth[p] * clothT + pairK[p] * penFlesh + pairKb[p] * penBone * penBone;
      kEff = pairK[p] + 2.0 * pairKb[p] * penBone;
    }
    const wN = abaPairInvMass(st, bA, lAx, lAy, lAz, bB, lBx, lBy, lBz, nx, ny, nz);
    const mEff = 1.0 / wN;
    // Critically damped implicit 1-DOF coupled response: strictly dissipative (ZERO mechanical energy creation!)
    const cCrit = 2.0 * Math.sqrt(kEff * mEff);
    const cEff = Math.max(pairC[p] * Math.min(1.0, pen / 0.004), 0.90 * cCrit);
    const fnNum = fEl - (cEff + dt * kEff) * vn;
    if (fnNum <= 0) continue;
    const fn = fnNum / (1.0 + (dt * cEff + dt * dt * kEff) * wN);

    const vtx = rvx - vn * nx, vty = rvy - vn * ny, vtz = rvz - vn * nz;
    const vtMag = Math.hypot(vtx, vty, vtz);
    let ftx = 0, fty = 0, ftz = 0;
    if (vtMag > 1e-6) {
      const tx = vtx / vtMag, ty = vty / vtMag, tz = vtz / vtMag;
      const wT = abaPairInvMass(st, bA, lAx, lAy, lAz, bB, lBx, lBy, lBz, tx, ty, tz);
      // Bounded Coulomb impulse: never reverses relative tangential velocity in one substep!
      const ftMag = Math.min(pairMu[p] * fn, vtMag / (dt * wT));
      ftx = -ftMag * tx; fty = -ftMag * ty; ftz = -ftMag * tz;
    }
    const Fx = fn * nx + ftx, Fy = fn * ny + fty, Fz = fn * nz + ftz;

    // Exact Newton's 3rd Law: +F on B and -F on A at the EXACT SAME world midpoint (px, py, pz)!
    addWorldForceToBody(R_w, f_ext, bB, +Fx, +Fy, +Fz, lBx, lBy, lBz);
    addWorldForceToBody(R_w, f_ext, bA, -Fx, -Fy, -Fz, lAx, lAy, lAz);

    selfColSum += fn;
    if ((pairFlags[p] & 1) !== 0) armClipSum += fn;
  }
  st.selfCollisionForce = selfColSum;
  st.armTrunkClipForce = armClipSum;

  // Finalize pure physical pA_base = gyro_bias - f_ext (clean of environmental contacts for the active-set loop!)
  for (let i = 0; i < BIPED_NUM_BODIES * 6; i++) {
    pA_base[i] -= f_ext[i];
  }

  // 2d. UNIFIED GROUND & OBSTACLE CANDIDATE COLLECTION (ONE Flesh Compliance Law + Rolling-Safe Tangential Deflection!)
  //     All active ground AND obstacle contacts enter the exact same active-set loop below:
  //       ZERO tensile ground adhesion (fn_post >= 0), ZERO Coulomb excess (|ft_post| <= mu*fn_post),
  //       ZERO fake rolling drag (integrates tangential slip s += dt*vt_post), ZERO obstacle brace creep!
  const contacts = m.contacts;
  const acCap = st._acCap;
  const acBody = st._acBody, acCtIdx = st._acCtIdx, acIsObs = st._acIsObs;
  const acMode = st._acMode, acSlideLim = st._acSlideLim, acSlideDenom = st._acSlideDenom;
  const acLx = st._acLx, acLy = st._acLy, acLz = st._acLz;
  const acNx = st._acNx, acNy = st._acNy, acNz = st._acNz;
  const acNbx = st._acNbx, acNby = st._acNby, acNbz = st._acNbz;
  const acVwx = st._acVwx, acVwy = st._acVwy, acVwz = st._acVwz;
  const acCwx = st._acCwx, acCwy = st._acCwy, acCwz = st._acCwz;
  const acDeflx = st._acDeflx, acDefly = st._acDefly, acDeflz = st._acDeflz;
  const acFnRhs = st._acFnRhs, acMn = st._acMn;
  const acFtxRhs = st._acFtxRhs, acFtyRhs = st._acFtyRhs, acFtzRhs = st._acFtzRhs, acMt = st._acMt;
  const acKt = st._acKt, acCtD = st._acCtD, acMu = st._acMu, acFnPost = st._acFnPost;
  let nAc = 0;
  let handContactSum = 0, dorsalHandSum = 0;

  const pushCandidate = (ci, ct, isObs, pen, nx, ny, nz, mu, r0, r1, r2, r3, r4, r5, r6, r7, r8) => {
    if (nAc >= acCap) return;
    const bi = ct.bodyIdx, vo = bi * 6;
    const nbx = r0 * nx + r3 * ny + r6 * nz;
    const nby = r1 * nx + r4 * ny + r7 * nz;
    const nbz = r2 * nx + r5 * ny + r8 * nz;
    // Directional anatomical Palmar vs. Dorsal hand contact physics:
    // Palms (HAND_L local -X, HAND_R local +X) have padded fibro-fatty cushions & full friction (1.0x mu).
    // Backs of hands (dorsum) are bony/thin-skinned, slippery (0.28x mu), and yield weakly under load!
    let effMu = mu;
    let handPadScale = 1.0;
    let isDorsalHand = false;
    if (bi === BIPED_BODY.HAND_L || bi === BIPED_BODY.HAND_R) {
      const palmDot = bi === BIPED_BODY.HAND_L ? nbx : -nbx;
      if (palmDot < 0.25) {
        const dorsalFrac = Math.min(1.0, (0.25 - palmDot) / 0.85);
        effMu = mu * (1.0 - 0.72 * dorsalFrac);
        handPadScale = 1.0 - 0.55 * dorsalFrac;
        isDorsalHand = dorsalFrac > 0.25;
      }
    }
    const lsx = ct.lx - ct.radius * nbx;
    const lsy = ct.ly - ct.radius * nby;
    const lsz = ct.lz - ct.radius * nbz;

    const wxB = v[vo + 0], wyB = v[vo + 1], wzB = v[vo + 2];
    const vbx = v[vo + 3] + (wyB * lsz - wzB * lsy);
    const vby = v[vo + 4] + (wzB * lsx - wxB * lsz);
    const vbz = v[vo + 5] + (wxB * lsy - wyB * lsx);
    const vwx = r0 * vbx + r1 * vby + r2 * vbz;
    const vwy = r3 * vbx + r4 * vby + r5 * vbz;
    const vwz = r6 * vbx + r7 * vby + r8 * vbz;

    // Exact convective point acceleration omega x v_pt_body in world coordinates (consistent with Featherstone spatial accel!)
    const cbx = wyB * vbz - wzB * vby;
    const cby = wzB * vbx - wxB * vbz;
    const cbz = wxB * vby - wyB * vbx;
    const cwx = r0 * cbx + r1 * cby + r2 * cbz;
    const cwy = r3 * cbx + r4 * cby + r5 * cbz;
    const cwz = r6 * cbx + r7 * cby + r8 * cbz;

    const vn = vwx * nx + vwy * ny + vwz * nz;
    const convN = cwx * nx + cwy * ny + cwz * nz;

    // Smooth two-layer flesh compliance: F_el = ks*pen + kb*max(0, pen-hs)^2, K_eff = ks + 2*kb*max(0, pen-hs)
    // Bound extreme riser spikes smoothly at 0.08 m while preserving realistic ground compression
    const penC = pen > 0.08 ? 0.08 : pen;
    const penBone = penC > ct.hs ? (penC - ct.hs) : 0;
    const fEl = (ct.ks * penC + ct.kb * penBone * penBone) * handPadScale;
    const kEff = (ct.ks + 2.0 * ct.kb * penBone) * handPadScale;
    const cnEff = ct.cn * Math.min(1.0, penC / 0.004) * handPadScale;
    const mn = dt * cnEff + dt * dt * kEff;
    const fnRhs = fEl - (cnEff + dt * kEff) * vn - mn * convN;
    if (fnRhs <= 0) {
      if (isObs) st.obsStuck[ci] = 0; else st.contactStuck[ci] = 0;
      return;
    }
    if (bi === BIPED_BODY.HAND_L || bi === BIPED_BODY.HAND_R) {
      handContactSum += fnRhs;
      if (isDorsalHand) dorsalHandSum += fnRhs;
    }

    const stuckArr = isObs ? st.obsStuck : st.contactStuck;
    const deflArr = isObs ? st.obsDefl : st.contactDefl;
    const ao = ci * 3;
    let sx = 0, sy = 0, sz = 0;
    if (stuckArr[ci]) {
      sx = deflArr[ao + 0]; sy = deflArr[ao + 1]; sz = deflArr[ao + 2];
      const sn = sx * nx + sy * ny + sz * nz;
      sx -= sn * nx; sy -= sn * ny; sz -= sn * nz;
    } else {
      stuckArr[ci] = 1;
      deflArr[ao + 0] = 0; deflArr[ao + 1] = 0; deflArr[ao + 2] = 0;
    }

    const k = nAc++;
    acBody[k] = bi; acCtIdx[k] = ci; acIsObs[k] = isObs ? 1 : 0;
    acMode[k] = 1; // Start in stick; active-set loop releases tensile & switches stick->slide against EXACT solved fn_post!
    acSlideLim[k] = effMu * fnRhs;
    acSlideDenom[k] = 0;
    acLx[k] = lsx; acLy[k] = lsy; acLz[k] = lsz;
    acNx[k] = nx; acNy[k] = ny; acNz[k] = nz;
    acNbx[k] = nbx; acNby[k] = nby; acNbz[k] = nbz;
    acVwx[k] = vwx; acVwy[k] = vwy; acVwz[k] = vwz;
    acCwx[k] = cwx; acCwy[k] = cwy; acCwz[k] = cwz;
    acDeflx[k] = sx; acDefly[k] = sy; acDeflz[k] = sz;
    acFnRhs[k] = fnRhs; acMn[k] = mn;
    acKt[k] = ct.kt; acCtD[k] = ct.ctD; acMu[k] = effMu;
    acFnPost[k] = fnRhs;
  };

  for (let ci = 0; ci < contacts.length; ci++) {
    const ct = contacts[ci];
    const bi = ct.bodyIdx, ro = bi * 9, po = bi * 3;
    const r0 = R_w[ro + 0], r1 = R_w[ro + 1], r2 = R_w[ro + 2];
    const r3 = R_w[ro + 3], r4 = R_w[ro + 4], r5 = R_w[ro + 5];
    const r6 = R_w[ro + 6], r7 = R_w[ro + 7], r8 = R_w[ro + 8];
    const wx = p_w[po + 0] + r0 * ct.lx + r1 * ct.ly + r2 * ct.lz;
    const wy = p_w[po + 1] + r3 * ct.lx + r4 * ct.ly + r5 * ct.lz;
    const wz = p_w[po + 2] + r6 * ct.lx + r7 * ct.ly + r8 * ct.lz;

    const surf = sampleSurface ? sampleSurface(wx, wz) : DEFAULT_SURF;
    const pen = ct.radius + surf.ny * (surf.y - wy);
    if (pen > 0) {
      pushCandidate(ci, ct, false, pen, surf.nx, surf.ny, surf.nz, surf.mu ?? COBBLE_FRICTION, r0, r1, r2, r3, r4, r5, r6, r7, r8);
    } else {
      st.contactStuck[ci] = 0;
    }

    if (sampleObstacle) {
      const obs = sampleObstacle(wx, wy, wz, ct.radius);
      if (obs && obs.pen > 0) {
        pushCandidate(ci, ct, true, obs.pen, obs.nx, obs.ny, obs.nz, obs.mu ?? 0.65, r0, r1, r2, r3, r4, r5, r6, r7, r8);
      } else {
        st.obsStuck[ci] = 0;
      }
    } else {
      st.obsStuck[ci] = 0;
    }
  }

  // 3. Per-Muscle-Group Biological Muscle Dynamics (Sex-Specific Directional Caps + Anderson 2007 Force-Length +
  //    Hill Zero-Floor vMax + Low Tonic Floor + Flexed-Knee Gastroc Coupling + Soft Overdrive Past ROM)
  //    + Always-On Conservative Silder (2007) / Riener & Edrich (1999) Biarticular Passive Tissue Coupling
  //    + Predictive Unilateral Progressive Implicit ROM Ligament Stops (< 3 deg hyperextension!)
  const female = m.sex === 'female';
  const ageYears = env?.ageYears ?? null;
  let ageTauScale = 1.0, ageVelScale = 1.0;
  if (ageYears != null) {
    if (ageYears > 45) {
      const f = Math.min(1, (ageYears - 45) / 35);
      ageTauScale = 1.0 - 0.30 * f;
      ageVelScale = 1.0 - 0.24 * f;
    } else if (ageYears < 16) {
      const f = Math.max(0.35, ageYears / 16);
      ageTauScale = 0.45 + 0.55 * f;
      ageVelScale = 0.85 + 0.15 * f;
    }
  }
  const refMass = female ? 62.5 : 76.0;
  const massRatio = Math.max(0.55, Math.min(1.65, m.totalMass / refMass));
  const musScale = massRatio * strengthScale * ageTauScale;
  const ligScale = Math.max(0.55, Math.min(1.65, m.totalMass / 76.0)); // Connective tissue independent of training strengthScale!
  const isDefaultDt = Math.abs(dt - BIPED_SUBSTEP_DT) < 1e-6;
  const satState = st._satState;
  const tauRhsM = st._tauRhsM, impM = st._impM, loM = st._loM, hiM = st._hiM;
  const romRhs = st._romRhs, romImp = st._romImp, romSign = st._romSign;
  const passRhs = st._passRhs, passImp = st._passImp;
  const actPos = st.actPos, actNeg = st.actNeg;

  passRhs.fill(0);
  passImp.fill(0);

  // Conservative potential-derived passive biarticular & uniarticular tissue coupling (Silder 2007 / Riener & Edrich 1999 /
  // Cholewicki & McGill 1996 / Hicks 1954 Windlass): derived from scalar potentials U(q) so energy transfer is strictly conservative!
  const passScale = ligScale;

  // A. Spinal Intervertebral Discs (Annulus Fibrosus) + Anterior Longitudinal Ligament (ALL) + Thoracolumbar Fascia:
  //    Centers lumbar & thoracic spine elastically toward neutral upright alignment and sharply resists backward swayback hyperextension!
  const qLumP = st.q[BIPED_J.LUMBAR_PITCH], qdLumP = st.qd[BIPED_J.LUMBAR_PITCH];
  const qThP  = st.q[BIPED_J.THORAX_PITCH], qdThP  = st.qd[BIPED_J.THORAX_PITCH];
  for (const [jSp, q0Sp, kDisc, qAllLo, qFlexHi] of [
    [BIPED_J.LUMBAR_PITCH, 0.04, 12.0, -0.08, 0.46],
    [BIPED_J.THORAX_PITCH, 0.04, 10.0, -0.02, 0.36],
    // Cervical discs + anterior cervical ligament + posterior nuchal ligament (prevents chin-sky whiplash & bobblehead!)
    [BIPED_J.NECK_PITCH,   0.00,  5.5, -0.26, 0.36],
  ]) {
    const qS = st.q[jSp], qdS = st.qd[jSp];
    const kD = passScale * kDisc;
    passRhs[jSp] += -kD * (qS - q0Sp) - dt * kD * qdS;
    passImp[jSp] += dt * dt * kD;
    // Anterior Longitudinal Ligament (ALL) + posterior facet stop against backward hyperextension
    const isNeck = jSp === BIPED_J.NECK_PITCH;
    const allGain = isNeck ? 0.45 : 1.40;
    const tlGain  = isNeck ? 0.45 : 1.00;
    const sAll = -8.5 * (qS - qAllLo);
    const eAll = passScale * allGain * softExpVal(sAll);
    const kAll = passScale * allGain * 8.5 * softExpDeriv(sAll);
    passRhs[jSp] += eAll - dt * kAll * qdS;
    passImp[jSp] += dt * dt * kAll;
    // Supraspinous / nuchal ligament & thoracolumbar fascia against deep slump flexion
    const sTl = 6.0 * (qS - qFlexHi);
    const eTl = passScale * tlGain * softExpVal(sTl);
    const kTl = passScale * tlGain * 6.0 * softExpDeriv(sTl);
    passRhs[jSp] -= eTl + dt * kTl * qdS;
    passImp[jSp] += dt * dt * kTl;
  }
  for (const [jSp, kDisc] of [
    [BIPED_J.LUMBAR_ROLL, 6.0], [BIPED_J.THORAX_ROLL, 5.0], [BIPED_J.NECK_ROLL, 4.0],
    [BIPED_J.LUMBAR_YAW,  4.5], [BIPED_J.THORAX_YAW,  4.0], [BIPED_J.NECK_YAW,  2.5],
  ]) {
    const kD = passScale * kDisc;
    passRhs[jSp] += -kD * st.q[jSp] - dt * kD * st.qd[jSp];
    passImp[jSp] += dt * dt * kD;
  }

  for (const [jH, jHR, jK, jA, jT] of [
    [BIPED_J.HIP_L_PITCH, BIPED_J.HIP_L_ROLL, BIPED_J.KNEE_L, BIPED_J.ANKLE_L_PITCH, BIPED_J.TOE_L_PITCH],
    [BIPED_J.HIP_R_PITCH, BIPED_J.HIP_R_ROLL, BIPED_J.KNEE_R, BIPED_J.ANKLE_R_PITCH, BIPED_J.TOE_R_PITCH],
  ]) {
    const qH = st.q[jH], qHR = st.q[jHR], qK = st.q[jK], qA = st.q[jA], qT = st.q[jT];
    const qdH = st.qd[jH], qdHR = st.qd[jHR], qdK = st.qd[jK], qdA = st.qd[jA], qdT = st.qd[jT];
    // 1. Hamstrings: resists hip flexion combined with straight knee
    const sHam = 5.1 * (qH - 0.538) - 3.9 * qK;
    const eHam = passScale * 0.65 * softExpVal(sHam);
    const kHam = passScale * 0.65 * softExpDeriv(sHam);
    const vHam = 5.1 * qdH - 3.9 * qdK;
    passRhs[jH] -= (eHam + dt * kHam * vHam) * 1.0;
    passRhs[jK] += (eHam + dt * kHam * vHam) * (3.9 / 5.1);
    passImp[jH] += dt * dt * kHam * 5.1;
    passImp[jK] += dt * dt * kHam * (3.9 * 3.9 / 5.1);

    // 2. Rectus femoris: resists hip extension combined with deep knee flexion
    const sRF = -3.1 * (qH + 0.426) + 1.9 * (qK - 0.65);
    const eRF = passScale * 0.55 * softExpVal(sRF);
    const kRF = passScale * 0.55 * softExpDeriv(sRF);
    const vRF = -3.1 * qdH + 1.9 * qdK;
    passRhs[jH] += (eRF + dt * kRF * vRF) * 1.0;
    passRhs[jK] -= (eRF + dt * kRF * vRF) * (1.9 / 3.1);
    passImp[jH] += dt * dt * kRF * 3.1;
    passImp[jK] += dt * dt * kRF * (1.9 * 1.9 / 3.1);

    // 3. Gastrocnemius: resists ankle dorsiflexion combined with straight knee (exact potential derivative!)
    const sGas = 4.5 * (qA - 0.14) - 2.2 * qK;
    const eGas = passScale * 0.60 * softExpVal(sGas);
    const kGas = passScale * 0.60 * softExpDeriv(sGas);
    const vGas = 4.5 * qdA - 2.2 * qdK;
    passRhs[jA] -= (eGas + dt * kGas * vGas) * 1.0;
    passRhs[jK] += (eGas + dt * kGas * vGas) * (2.2 / 4.5);
    passImp[jA] += dt * dt * kGas * 4.5;
    passImp[jK] += dt * dt * kGas * (2.2 * 2.2 / 4.5);

    // 4. Plantar Fascia Windlass Mechanism (Hicks 1954) + Achilles Tendon Elastic Recoil (true slack lengths ~14-20 deg):
    //    Ball-of-foot dorsiflexion (qT > 0.24) winds the plantar aponeurosis tight & transfers springy plantarflexion recoil to ankle!
    const sWind = 3.5 * (qT - 0.24) + 2.2 * (qA - 0.24);
    const eWind = passScale * 0.28 * softExpVal(sWind);
    const kWind = passScale * 0.28 * softExpDeriv(sWind);
    const vWind = 3.5 * qdT + 2.2 * qdA;
    passRhs[jT] -= (eWind + dt * kWind * vWind) * 1.0;
    passRhs[jA] -= (eWind + dt * kWind * vWind) * (2.2 / 3.5);
    passImp[jT] += dt * dt * kWind * 3.5;
    passImp[jA] += dt * dt * kWind * (2.2 * 2.2 / 3.5);

    const sAch = 4.2 * (qA - 0.34);
    const eAch = passScale * 0.45 * softExpVal(sAch), kAch = passScale * 0.45 * 4.2 * softExpDeriv(sAch);
    passRhs[jA] -= eAch + dt * kAch * qdA; passImp[jA] += dt * dt * kAch;

    // 5. Psoas Major (Lumbo-Pelvic-Hip Biarticular Coupling): checks combined trailing-hip extension + lumbar swayback!
    const sPsoas = -3.8 * (qLumP + 0.04) - 2.4 * (qH + 0.10);
    const ePsoas = passScale * 0.50 * softExpVal(sPsoas);
    const kPsoas = passScale * 0.50 * softExpDeriv(sPsoas);
    const vPsoas = -3.8 * qdLumP - 2.4 * qdH;
    passRhs[BIPED_J.LUMBAR_PITCH] += (ePsoas + dt * kPsoas * vPsoas) * 1.0;
    passRhs[jH] += (ePsoas + dt * kPsoas * vPsoas) * (2.4 / 3.8);
    passImp[BIPED_J.LUMBAR_PITCH] += dt * dt * kPsoas * 3.8;
    passImp[jH] += dt * dt * kPsoas * (2.4 * 2.4 / 3.8);

    // 6. Iliofemoral ("Y") Ligament & IT-Band Lateral Hip Fascia (stops hip hyperextension & Trendelenburg pelvic drop!)
    const sHF = -5.1 * (qH + 0.24);
    const eHF = passScale * 0.65 * softExpVal(sHF), kHF = passScale * 0.65 * 5.1 * softExpDeriv(sHF);
    passRhs[jH] += eHF - dt * kHF * qdH; passImp[jH] += dt * dt * kHF;

    const sITB = -6.0 * (qHR + 0.18);
    const eITB = passScale * 0.55 * softExpVal(sITB), kITB = passScale * 0.55 * 6.0 * softExpDeriv(sITB);
    passRhs[jHR] += eITB - dt * kITB * qdHR; passImp[jHR] += dt * dt * kITB;

    const sKE = 3.5 * (qK - 1.92);
    const eKE = passScale * 0.45 * softExpVal(sKE), kKE = passScale * 0.45 * 3.5 * softExpDeriv(sKE);
    passRhs[jK] -= eKE + dt * kKE * qdK; passImp[jK] += dt * dt * kKE;
  }

  // Abdominal Wall + Intra-Abdominal Pressure (IAP) Core Co-Contraction (Cholewicki & McGill 1996):
  // Strictly 0 when passive === true or uncommanded (open-loop); scales spinal rigidity & core tone only when actively commanded!
  const coreBrace = passive ? 0 : Math.max(0, Math.min(1, env?.coreBrace ?? 0));

  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    const sp = specs[j];
    const qj = st.q[j], qdj = st.qd[j];
    // Always-on baseline passive synovial/tissue viscosity in BOTH active and passive modes!
    const kdPass = Math.max(0.18, sp.kd * 0.06 * ligScale);
    passRhs[j] -= kdPass * qdj;
    passImp[j] += dt * kdPass;

    // Sex-specific directional isometric caps + directional Anderson (2007) Force-Length curves!
    const basePos = (female ? sp.maxTauPosF : sp.maxTauPos) * musScale;
    const baseNeg = (female ? sp.maxTauNegF : sp.maxTauNeg) * musScale;
    let flPos = forceLengthFactor(qj, sp.qOptPos, sp.qWidPos);
    let flNeg = forceLengthFactor(qj, sp.qOptNeg, sp.qWidNeg);
    // Flexed-knee gastrocnemius attenuation (-25% plantarflexion capacity at 90 deg knee flexion!)
    if (j === BIPED_J.ANKLE_L_PITCH) flNeg *= (1.0 - 0.25 * Math.min(1.0, st.q[BIPED_J.KNEE_L] / 1.57));
    else if (j === BIPED_J.ANKLE_R_PITCH) flNeg *= (1.0 - 0.25 * Math.min(1.0, st.q[BIPED_J.KNEE_R] / 1.57));

    const maxPosIso = basePos * flPos;
    const maxNegIso = baseNeg * flNeg;
    const aRise = isDefaultDt ? sp.alphaRise5ms : (1 - Math.exp(-dt / sp.tauAct));
    const aDecay = isDefaultDt ? sp.alphaDecay5ms : (1 - Math.exp(-dt / sp.tauDeact));

    if (!passive) {
      // Scale PD servo gains proportionally to joint strength; allow ±0.60 rad soft target overdrive past ROM
      // so straight knees/elbows recruit 100% physiological extension torque while progressive ROM stops hold < 3 deg!
      const gainScale = (female ? (sp.maxTauPosF + sp.maxTauNegF) / Math.max(1, sp.maxTauPos + sp.maxTauNeg) : 1.0) * musScale;
      const isCorePitch = j === BIPED_J.LUMBAR_PITCH || j === BIPED_J.THORAX_PITCH;
      const isCoreLat   = j <= BIPED_J.THORAX_YAW && !isCorePitch;
      const isNeck = j >= BIPED_J.NECK_PITCH && j <= BIPED_J.NECK_YAW;
      // Load-adaptive physiological arm/elbow compliance (Collins 2009):
      // Free-swinging walking/running arms swing as compliant ballistic pendulums (zeta ~ 0.65, zero rigid molasses!),
      // stiffening immediately to 1.0x push-up/hauling co-contraction whenever hands bear weight, carry payload, or recover!
      const isElbow = j === BIPED_J.ELBOW_L || j === BIPED_J.ELBOW_R;
      const isShld  = j === BIPED_J.SHOULDER_L_PITCH || j === BIPED_J.SHOULDER_L_ROLL || j === BIPED_J.SHOULDER_L_YAW
        || j === BIPED_J.SHOULDER_R_PITCH || j === BIPED_J.SHOULDER_R_ROLL || j === BIPED_J.SHOULDER_R_YAW;
      const isLeftArm = j >= BIPED_J.CLAVICLE_L_ELEV && j <= BIPED_J.WRIST_L_ROLL;
      const armLoaded = Boolean(env?.recovering) || handContactSum > 6.0 || (isLeftArm ? st.payloadMassL > 0.5 : st.payloadMassR > 0.5);
      const armKpScale = !armLoaded ? (isElbow ? 0.28 : (isShld ? 0.52 : 1.0)) : 1.0;
      const armKdScale = !armLoaded ? (isElbow ? 0.16 : (isShld ? 0.36 : 1.0)) : 1.0;
      const coreKpAdd = isCorePitch ? (1.35 * coreBrace) : (isCoreLat ? ((env?.recovering ? 1.15 : 0.35) * coreBrace) : (isNeck ? 0.55 * coreBrace : 0));
      const coreKdAdd = isCorePitch ? (1.15 * coreBrace) : (isCoreLat ? ((env?.recovering ? 0.95 : 0.30) * coreBrace) : (isNeck ? 0.55 * coreBrace : 0));
      const kpJ = sp.kp * gainScale * (1.0 + coreKpAdd) * armKpScale;
      const kdJ = sp.kd * gainScale * (1.0 + coreKdAdd) * armKdScale;
      const rawT = targetQ[j];
      const qDes = rawT !== rawT ? sp.def : Math.max(sp.min - 0.60, Math.min(sp.max + 0.60, rawT));
      const tRhs = kpJ * (qDes - qj - dt * qdj) - kdJ * qdj;

      // Directional Hill force-velocity curve (STRICT 0.0 concentric floor at v >= vMax!)
      const capPos = maxPosIso * hillForceVelocity(qdj / (sp.vMaxPos * ageVelScale));
      const capNeg = maxNegIso * hillForceVelocity(-qdj / (sp.vMaxNeg * ageVelScale));

      const ePos = tRhs > 0 ? Math.min(1.0, tRhs / Math.max(1.0, maxPosIso)) : 0;
      const eNeg = tRhs < 0 ? Math.min(1.0, -tRhs / Math.max(1.0, maxNegIso)) : 0;
      actPos[j] += (ePos - actPos[j]) * (ePos > actPos[j] ? aRise : aDecay);
      actNeg[j] += (eNeg - actNeg[j]) * (eNeg > actNeg[j] ? aRise : aDecay);

      // Low realistic tonic floor (0.04-0.05) + active abdominal/erector IAP core co-contraction tone on spine (0..5)!
      const srs = (isCorePitch || (isCoreLat && env?.recovering)) ? (sp.srsFloor + 0.50 * coreBrace) : (isCoreLat ? (sp.srsFloor + 0.18 * coreBrace) : sp.srsFloor);
      const hi = Math.min(capPos, (actPos[j] + srs) * capPos);
      const lo = -Math.min(capNeg, (actNeg[j] + srs) * capNeg);

      tauRhsM[j] = tRhs;
      impM[j] = dt * kdJ + dt * dt * kpJ;
      hiM[j] = hi;
      loM[j] = lo;
      satState[j] = tRhs >= hi ? 1 : (tRhs <= lo ? -1 : 0);
    } else {
      actPos[j] += (0 - actPos[j]) * aDecay;
      actNeg[j] += (0 - actNeg[j]) * aDecay;
      tauRhsM[j] = 0;
      impM[j] = 0;
      hiM[j] = 0;
      loM[j] = 0;
      satState[j] = 0;
    }

    // Predictive unilateral progressive implicit ROM ligament stops: tau = k0*d*(1 + d/0.05) (< 3 deg hyperextension!)
    const qPred = qj + dt * qdj;
    const k0 = sp.kRom * ligScale;
    const c0 = Math.sqrt(k0 * Math.max(0.02, sp.arm + 0.04)) * 1.1;
    if (qj < sp.min || qPred < sp.min) {
      const penL = Math.max(0, sp.min - qj);
      const kEff = k0 * (1.0 + 2.0 * penL / 0.05);
      const tauEl = k0 * penL * (1.0 + penL / 0.05);
      const tRom = tauEl + kEff * Math.max(0, sp.min - qPred - penL) - kEff * dt * qdj - c0 * qdj;
      if (tRom > 0) {
        romRhs[j] = tRom;
        romImp[j] = dt * c0 + dt * dt * kEff;
        romSign[j] = 1;
      } else {
        romRhs[j] = 0; romImp[j] = 0; romSign[j] = 0;
      }
    } else if (qj > sp.max || qPred > sp.max) {
      const penH = Math.max(0, qj - sp.max);
      const kEff = k0 * (1.0 + 2.0 * penH / 0.05);
      const tauEl = k0 * penH * (1.0 + penH / 0.05);
      const tRom = -tauEl - kEff * Math.max(0, qPred - sp.max - penH) - kEff * dt * qdj - c0 * qdj;
      if (tRom < 0) {
        romRhs[j] = tRom;
        romImp[j] = dt * c0 + dt * dt * kEff;
        romSign[j] = -1;
      } else {
        romRhs[j] = 0; romImp[j] = 0; romSign[j] = 0;
      }
    } else {
      romRhs[j] = 0; romImp[j] = 0; romSign[j] = 0;
    }
  }

  // 4-7. UNIFIED CONVERGED ACTIVE-SET FEATHERSTONE ABA (Contacts + Obstacles + Motors + Unilateral ROM Stops!)
  //      Converges in 1-3 iterations normally (cap 8) -> ZERO tensile ground pull, ZERO Coulomb excess, ZERO maxTau leak!
  const maxIter = env?.maxIter ?? 12; // active-set passes; the training gym may run fewer (js/biped-gym-gpu.js)
  for (let iter = 0; iter < maxIter; iter++) {
    IA.set(IA_base);
    pA.set(pA_base);

    // Add ONLY currently active contacts (ground + obstacle unified!) with exact stick vs solved-cone slide impedances
    for (let k = 0; k < nAc; k++) {
      const mode = acMode[k];
      if (mode === 0) continue;
      const bi = acBody[k], ro = bi * 9, fo = bi * 6;
      const nx = acNx[k], ny = acNy[k], nz = acNz[k];
      const vwx = acVwx[k], vwy = acVwy[k], vwz = acVwz[k];
      const vn = vwx * nx + vwy * ny + vwz * nz;
      const vtx = vwx - vn * nx, vty = vwy - vn * ny, vtz = vwz - vn * nz;
      const cwx = acCwx[k], cwy = acCwy[k], cwz = acCwz[k];
      const cn = cwx * nx + cwy * ny + cwz * nz;
      const ctx = cwx - cn * nx, cty = cwy - cn * ny, ctz = cwz - cn * nz;

      let ftx, fty, ftz, mt;
      if (mode === 1) {
        const kt = acKt[k], ctD = acCtD[k];
        mt = dt * ctD + dt * dt * kt;
        ftx = -kt * (acDeflx[k] + dt * vtx) - ctD * vtx - mt * ctx;
        fty = -kt * (acDefly[k] + dt * vty) - ctD * vty - mt * cty;
        ftz = -kt * (acDeflz[k] + dt * vtz) - ctD * vtz - mt * ctz;
      } else {
        const maxFt = Math.max(0, acSlideLim[k]);
        const vtMag = Math.hypot(vtx, vty, vtz);
        const denom = Math.max(acSlideDenom[k], vtMag, 0.04);
        if (vtMag > 1e-4 || acSlideDenom[k] > 0) {
          const cSlide = maxFt / denom;
          mt = dt * cSlide;
          ftx = -cSlide * vtx - mt * ctx;
          fty = -cSlide * vty - mt * cty;
          ftz = -cSlide * vtz - mt * ctz;
        } else {
          // Near-zero sliding speed: pull smoothly along tangential spring direction capped at maxFt
          const sMag = Math.hypot(acDeflx[k], acDefly[k], acDeflz[k]);
          mt = dt * acCtD[k];
          if (sMag > 1e-8) {
            const scS = -maxFt / sMag;
            ftx = scS * acDeflx[k] - mt * ctx;
            fty = scS * acDefly[k] - mt * cty;
            ftz = scS * acDeflz[k] - mt * ctz;
          } else {
            ftx = -acCtD[k] * vtx; fty = -acCtD[k] * vty; ftz = -acCtD[k] * vtz;
          }
        }
      }
      acFtxRhs[k] = ftx; acFtyRhs[k] = fty; acFtzRhs[k] = ftz; acMt[k] = mt;

      const fwx = acFnRhs[k] * nx + ftx, fwy = acFnRhs[k] * ny + fty, fwz = acFnRhs[k] * nz + ftz;
      const r0 = R_w[ro + 0], r1 = R_w[ro + 1], r2 = R_w[ro + 2];
      const r3 = R_w[ro + 3], r4 = R_w[ro + 4], r5 = R_w[ro + 5];
      const r6 = R_w[ro + 6], r7 = R_w[ro + 7], r8 = R_w[ro + 8];
      const fbx = r0 * fwx + r3 * fwy + r6 * fwz;
      const fby = r1 * fwx + r4 * fwy + r7 * fwz;
      const fbz = r2 * fwx + r5 * fwy + r8 * fwz;
      const lsx = acLx[k], lsy = acLy[k], lsz = acLz[k];
      // pA = gyro - f_ext -> subtract contact wrench from pA!
      pA[fo + 0] -= lsy * fbz - lsz * fby;
      pA[fo + 1] -= lsz * fbx - lsx * fbz;
      pA[fo + 2] -= lsx * fby - lsy * fbx;
      pA[fo + 3] -= fbx; pA[fo + 4] -= fby; pA[fo + 5] -= fbz;
      addContactImpedance6(IA, bi * 36, lsx, lsy, lsz, acNbx[k], acNby[k], acNbz[k], acMn[k], mt);
    }

    // Pass 2: Backward Recursion (leaves 41 -> 1)
    for (let i = BIPED_NUM_BODIES - 1; i >= 1; i--) {
      const b = bodies[i], p = b.parent, jIdx = b.jointIdx;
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

      const sJ = satState[jIdx];
      const motTau = sJ === 0 ? tauRhsM[jIdx] : (sJ > 0 ? hiM[jIdx] : loM[jIdx]);
      const motImp = sJ === 0 ? impM[jIdx] : 0;
      const Di = ax * u0 + ay * u1 + az * u2 + specs[jIdx].arm + motImp + passImp[jIdx] + romImp[jIdx];
      D[i] = Di;
      const invD = 1 / Di;
      const ui = (motTau + passRhs[jIdx] + romRhs[jIdx]) - (ax * pA[vo + 0] + ay * pA[vo + 1] + az * pA[vo + 2]);
      u[i] = ui;

      for (let r = 0; r < 6; r++) {
        const ur = U[vo + r] * invD, rr = r * 6;
        for (let c = 0; c < 6; c++) Ia_tmp[rr + c] = IA[io + rr + c] - ur * U[vo + c];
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
      const ox = b.offset[0], oy = b.offset[1], oz = b.offset[2], pvo = p * 6;
      const fpX = e0 * pa_tmp[3] + e3 * pa_tmp[4] + e6 * pa_tmp[5];
      const fpY = e1 * pa_tmp[3] + e4 * pa_tmp[4] + e7 * pa_tmp[5];
      const fpZ = e2 * pa_tmp[3] + e5 * pa_tmp[4] + e8 * pa_tmp[5];
      pA[pvo + 0] += (e0 * pa_tmp[0] + e3 * pa_tmp[1] + e6 * pa_tmp[2]) + (oy * fpZ - oz * fpY);
      pA[pvo + 1] += (e1 * pa_tmp[0] + e4 * pa_tmp[1] + e7 * pa_tmp[2]) + (oz * fpX - ox * fpZ);
      pA[pvo + 2] += (e2 * pa_tmp[0] + e5 * pa_tmp[1] + e8 * pa_tmp[2]) + (ox * fpY - oy * fpX);
      pA[pvo + 3] += fpX; pA[pvo + 4] += fpY; pA[pvo + 5] += fpZ;

      const pio = p * 36, hasOff = (ox !== 0 || oy !== 0 || oz !== 0);
      for (let col = 0; col < 6; col++) {
        let ma0 = 0, ma1 = 0, ma2 = 0, ml0 = 0, ml1 = 0, ml2 = 0;
        if (col < 3) {
          if (col === 0) { ma0 = e0; ma1 = e3; ma2 = e6; }
          else if (col === 1) { ma0 = e1; ma1 = e4; ma2 = e7; }
          else { ma0 = e2; ma1 = e5; ma2 = e8; }
          if (hasOff) {
            const ea0 = col === 0 ? 1 : 0, ea1 = col === 1 ? 1 : 0, ea2 = col === 2 ? 1 : 0;
            const rx = ea1 * oz - ea2 * oy, ry = ea2 * ox - ea0 * oz, rz = ea0 * oy - ea1 * ox;
            ml0 = e0 * rx + e1 * ry + e2 * rz; ml1 = e3 * rx + e4 * ry + e5 * rz; ml2 = e6 * rx + e7 * ry + e8 * rz;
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
        const flX = e0 * w3 + e3 * w4 + e6 * w5, flY = e1 * w3 + e4 * w4 + e7 * w5, flZ = e2 * w3 + e5 * w4 + e8 * w5;
        if (hasOff) {
          IA[pio + 0 * 6 + col] += (e0 * w0 + e3 * w1 + e6 * w2) + (oy * flZ - oz * flY);
          IA[pio + 1 * 6 + col] += (e1 * w0 + e4 * w1 + e7 * w2) + (oz * flX - ox * flZ);
          IA[pio + 2 * 6 + col] += (e2 * w0 + e5 * w1 + e8 * w2) + (ox * flY - oy * flX);
        } else {
          IA[pio + 0 * 6 + col] += e0 * w0 + e3 * w1 + e6 * w2;
          IA[pio + 1 * 6 + col] += e1 * w0 + e4 * w1 + e7 * w2;
          IA[pio + 2 * 6 + col] += e2 * w0 + e5 * w1 + e8 * w2;
        }
        IA[pio + 3 * 6 + col] += flX; IA[pio + 4 * 6 + col] += flY; IA[pio + 5 * 6 + col] += flZ;
      }
    }

    // Floating-Base Pelvis Solve: I^A_0 * a_0 = -p^A_0 (6x6 SPD Cholesky)
    pa_tmp[0] = -pA[0]; pa_tmp[1] = -pA[1]; pa_tmp[2] = -pA[2];
    pa_tmp[3] = -pA[3]; pa_tmp[4] = -pA[4]; pa_tmp[5] = -pA[5];
    solveSPD6(IA, pa_tmp, a);

    // Pass 3: Forward Acceleration Recursion (1 -> 41)
    for (let i = 1; i < BIPED_NUM_BODIES; i++) {
      const b = bodies[i], p = b.parent, jIdx = b.jointIdx;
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
      a[cao + 0] = ap0 + b.axis[0] * qddj;
      a[cao + 1] = ap1 + b.axis[1] * qddj;
      a[cao + 2] = ap2 + b.axis[2] * qddj;
      a[cao + 3] = ap3; a[cao + 4] = ap4; a[cao + 5] = ap5;
    }

    if (iter === maxIter - 1) break;
    let changed = false;

    // Active-set check 1: Release tensile contacts & enforce exact post-solve Coulomb cone (ZERO ground adhesion!)
    for (let k = 0; k < nAc; k++) {
      const mode = acMode[k];
      if (mode === 0) continue;
      const bi = acBody[k], ao = bi * 6, ro = bi * 9;
      const lsx = acLx[k], lsy = acLy[k], lsz = acLz[k];
      const abx = a[ao + 3] + (a[ao + 1] * lsz - a[ao + 2] * lsy);
      const aby = a[ao + 4] + (a[ao + 2] * lsx - a[ao + 0] * lsz);
      const abz = a[ao + 5] + (a[ao + 0] * lsy - a[ao + 1] * lsx);
      const awx = R_w[ro + 0] * abx + R_w[ro + 1] * aby + R_w[ro + 2] * abz;
      const awy = R_w[ro + 3] * abx + R_w[ro + 4] * aby + R_w[ro + 5] * abz;
      const awz = R_w[ro + 6] * abx + R_w[ro + 7] * aby + R_w[ro + 8] * abz;
      const nx = acNx[k], ny = acNy[k], nz = acNz[k];
      const an = awx * nx + awy * ny + awz * nz;
      const fnPost = acFnRhs[k] - acMn[k] * an;
      acFnPost[k] = fnPost;

      if (fnPost < -1e-3) {
        acMode[k] = 0;
        changed = true;
        continue;
      }
      const atx = awx - an * nx, aty = awy - an * ny, atz = awz - an * nz;
      const ftxP = acFtxRhs[k] - acMt[k] * atx;
      const ftyP = acFtyRhs[k] - acMt[k] * aty;
      const ftzP = acFtzRhs[k] - acMt[k] * atz;
      const ftMag = Math.hypot(ftxP, ftyP, ftzP);
      const coneLim = acMu[k] * Math.max(0, fnPost);
      const vpx = acVwx[k] + dt * (awx + acCwx[k]);
      const vpy = acVwy[k] + dt * (awy + acCwy[k]);
      const vpz = acVwz[k] + dt * (awz + acCwz[k]);
      const vpn = vpx * nx + vpy * ny + vpz * nz;
      const vtPostMag = Math.hypot(vpx - vpn * nx, vpy - vpn * ny, vpz - vpn * nz);
      if (mode === 1) {
        if (ftMag > coneLim + 1e-2) {
          acMode[k] = 2;
          acSlideLim[k] = coneLim;
          acSlideDenom[k] = Math.max(vtPostMag, 0.04);
          changed = true;
        }
      } else {
        const nextDenom = Math.max(vtPostMag, 0.04);
        if (ftMag > coneLim + 0.05 || Math.abs(acSlideLim[k] - coneLim) > Math.max(0.25, 0.01 * coneLim) || Math.abs(acSlideDenom[k] - nextDenom) > 0.02 * nextDenom) {
          acSlideLim[k] = iter >= 5 ? Math.min(coneLim, 0.5 * (acSlideLim[k] + coneLim)) : coneLim;
          acSlideDenom[k] = iter >= 5 ? Math.max(acSlideDenom[k], nextDenom) : nextDenom;
          changed = true;
        }
      }
    }

    // Active-set check 2: Motor Hill*activation torque bounds (ZERO hidden torque excess!)
    if (!passive) {
      for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
        const tPost = tauRhsM[j] - impM[j] * st.qdd[j];
        const sJ = satState[j];
        if (sJ === 0) {
          if (tPost > hiM[j] + 1e-4) { satState[j] = 1; changed = true; }
          else if (tPost < loM[j] - 1e-4) { satState[j] = -1; changed = true; }
        } else if (sJ === 1) {
          if (tPost < hiM[j] - 1e-3) { satState[j] = 0; changed = true; }
        } else {
          if (tPost > loM[j] + 1e-3) { satState[j] = 0; changed = true; }
        }
      }
    }

    // Active-set check 3: Unilateral ROM ligament stop release (never pulls a joint back into violation!)
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
      const rs = romSign[j];
      if (rs === 0) continue;
      const tRomP = romRhs[j] - romImp[j] * st.qdd[j];
      if (tRomP * rs < -1e-3) {
        romRhs[j] = 0; romImp[j] = 0; romSign[j] = 0;
        changed = true;
      }
    }

    if (!changed) break;
  }

  // Record EXACT applied motor torques (NEVER masked!) & signed violation diagnostic
  let powerSum = 0, maxTauV = 0;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    let tAct;
    if (passive) {
      tAct = 0;
    } else {
      const sJ = satState[j];
      tAct = sJ === 1 ? hiM[j] : (sJ === -1 ? loM[j] : (tauRhsM[j] - impM[j] * st.qdd[j]));
      const excHi = tAct - hiM[j], excLo = loM[j] - tAct;
      const v = excHi > excLo ? excHi : excLo;
      if (v > maxTauV) maxTauV = v;
      powerSum += Math.abs(tAct * (st.qd[j] + 0.5 * dt * st.qdd[j]));
    }
    st.tau[j] = tAct;
  }
  st.maxTauViolation = maxTauV;
  st.energyUsedJ += powerSum * dt;

  // Reconstruct EXACT post-solve contact forces, advance rolling-safe tangential spring deflection `s += dt * vt_post`,
  // and track TRUE palm pressure (`ct.isPalm` only — never airborne fingertips!) & Newtonian violation monitors!
  let footFL = 0, footFR = 0, heelFL = 0, heelFR = 0, ballFL = 0, ballFR = 0, toeFL = 0, toeFR = 0;
  let nonFootF = 0, palmFL = 0, palmFR = 0;
  let maxTensile = 0, maxCoulombExc = 0;
  for (let k = 0; k < nAc; k++) {
    const mode = acMode[k];
    const ci = acCtIdx[k], isObs = acIsObs[k] !== 0;
    const stuckArr = isObs ? st.obsStuck : st.contactStuck;
    const deflArr = isObs ? st.obsDefl : st.contactDefl;
    if (mode === 0) {
      stuckArr[ci] = 0;
      continue;
    }
    const ct = contacts[ci];
    const bi = acBody[k], ao = bi * 6, ro = bi * 9;
    const lsx = acLx[k], lsy = acLy[k], lsz = acLz[k];
    const abx = a[ao + 3] + (a[ao + 1] * lsz - a[ao + 2] * lsy);
    const aby = a[ao + 4] + (a[ao + 2] * lsx - a[ao + 0] * lsz);
    const abz = a[ao + 5] + (a[ao + 0] * lsy - a[ao + 1] * lsx);
    const awx = R_w[ro + 0] * abx + R_w[ro + 1] * aby + R_w[ro + 2] * abz;
    const awy = R_w[ro + 3] * abx + R_w[ro + 4] * aby + R_w[ro + 5] * abz;
    const awz = R_w[ro + 6] * abx + R_w[ro + 7] * aby + R_w[ro + 8] * abz;
    const nx = acNx[k], ny = acNy[k], nz = acNz[k];
    const an = awx * nx + awy * ny + awz * nz;
    const fnPost = acFnRhs[k] - acMn[k] * an;
    if (fnPost < 0 && -fnPost > maxTensile) maxTensile = -fnPost;

    const atx = awx - an * nx, aty = awy - an * ny, atz = awz - an * nz;
    const ftxP = acFtxRhs[k] - acMt[k] * atx;
    const ftyP = acFtyRhs[k] - acMt[k] * aty;
    const ftzP = acFtzRhs[k] - acMt[k] * atz;
    const ftMag = Math.hypot(ftxP, ftyP, ftzP);
    const fnPos = fnPost > 0 ? fnPost : 0;
    const cExc = ftMag - acMu[k] * fnPos;
    if (cExc > maxCoulombExc) maxCoulombExc = cExc;

    // Transport rolling-safe tangential spring deflection `s += dt * vt_post` (ZERO rolling drag!)
    const vpx = acVwx[k] + dt * (awx + acCwx[k]);
    const vpy = acVwy[k] + dt * (awy + acCwy[k]);
    const vpz = acVwz[k] + dt * (awz + acCwz[k]);
    const vpn = vpx * nx + vpy * ny + vpz * nz;
    let sx = acDeflx[k] + dt * (vpx - vpn * nx);
    let sy = acDefly[k] + dt * (vpy - vpn * ny);
    let sz = acDeflz[k] + dt * (vpz - vpn * nz);
    const sn = sx * nx + sy * ny + sz * nz;
    sx -= sn * nx; sy -= sn * ny; sz -= sn * nz;
    const maxS = (acMu[k] * fnPos) / Math.max(1.0, acKt[k]);
    const sMag = Math.hypot(sx, sy, sz);
    if (sMag > maxS && sMag > 1e-12) {
      const scS = maxS / sMag;
      sx *= scS; sy *= scS; sz *= scS;
    }
    const doff = ci * 3;
    deflArr[doff + 0] = sx; deflArr[doff + 1] = sy; deflArr[doff + 2] = sz;

    if (ct.isFoot && !isObs) {
      if (ct.side > 0) {
        footFL += fnPos;
        if (ct.isHeel) heelFL += fnPos;
        else if (ct.isToe) toeFL += fnPos;
        else ballFL += fnPos;
      } else {
        footFR += fnPos;
        if (ct.isHeel) heelFR += fnPos;
        else if (ct.isToe) toeFR += fnPos;
        else ballFR += fnPos;
      }
    } else {
      nonFootF += fnPos;
      if (ct.isPalm) {
        if (ct.side > 0) palmFL += fnPos; else palmFR += fnPos;
      }
    }
  }
  st.footForceL = footFL;
  st.footForceR = footFR;
  st.heelForceL = heelFL;
  st.heelForceR = heelFR;
  st.ballForceL = ballFL;
  st.ballForceR = ballFR;
  st.toeForceL = toeFL;
  st.toeForceR = toeFR;
  st.footContactL = footFL > 15;
  st.footContactR = footFR > 15;
  st.heelContactL = heelFL > 12;
  st.heelContactR = heelFR > 12;
  st.forefootContactL = (ballFL + toeFL) > 12;
  st.forefootContactR = (ballFR + toeFR) > 12;
  st.palmContactL = palmFL > 8;
  st.palmContactR = palmFR > 8;
  st.nonFootContactForce = nonFootF;
  st.handContactForce = handContactSum;
  st.dorsalHandContactForce = dorsalHandSum;
  st.maxTensileContactForce = maxTensile;
  st.maxCoulombExcess = maxCoulombExc;

  // 8. Exact Rotating-Base World-Frame + Midpoint Exponential-Map Quaternion Integration (200 Hz)
  //    Eliminates free-flight spinning trajectory & momentum drift while covering high rigging falls (30 m/s)!
  const w0x = st.v0[0], w0y = st.v0[1], w0z = st.v0[2];
  const vb0x = st.v0[3], vb0y = st.v0[4], vb0z = st.v0[5];
  let al0 = a[0], al1 = a[1], al2 = a[2], al3 = a[3], al4 = a[4], al5 = a[5];
  if (al0 > 2500 || al0 < -2500) { st.clampCount++; al0 = al0 > 2500 ? 2500 : -2500; }
  if (al1 > 2500 || al1 < -2500) { st.clampCount++; al1 = al1 > 2500 ? 2500 : -2500; }
  if (al2 > 2500 || al2 < -2500) { st.clampCount++; al2 = al2 > 2500 ? 2500 : -2500; }
  if (al3 > 2500 || al3 < -2500) { st.clampCount++; al3 = al3 > 2500 ? 2500 : -2500; }
  if (al4 > 2500 || al4 < -2500) { st.clampCount++; al4 = al4 > 2500 ? 2500 : -2500; }
  if (al5 > 2500 || al5 < -2500) { st.clampCount++; al5 = al5 > 2500 ? 2500 : -2500; }

  // Classical world-frame root linear velocity & acceleration: a_classical_body = a_spatial_lin + omega x v_lin
  const vw0x = R_w[0] * vb0x + R_w[1] * vb0y + R_w[2] * vb0z;
  const vw0y = R_w[3] * vb0x + R_w[4] * vb0y + R_w[5] * vb0z;
  const vw0z = R_w[6] * vb0x + R_w[7] * vb0y + R_w[8] * vb0z;
  const aclBx = al3 + (w0y * vb0z - w0z * vb0y);
  const aclBy = al4 + (w0z * vb0x - w0x * vb0z);
  const aclBz = al5 + (w0x * vb0y - w0y * vb0x);
  const awRootX = R_w[0] * aclBx + R_w[1] * aclBy + R_w[2] * aclBz;
  const awRootY = R_w[3] * aclBx + R_w[4] * aclBy + R_w[5] * aclBz;
  const awRootZ = R_w[6] * aclBx + R_w[7] * aclBy + R_w[8] * aclBz;

  let vw1x = vw0x + awRootX * dt;
  let vw1y = vw0y + awRootY * dt;
  let vw1z = vw0z + awRootZ * dt;
  const vLinSpd = Math.hypot(vw1x, vw1y, vw1z);
  if (vLinSpd > 30.0) {
    st.clampCount++;
    const scV = 30.0 / vLinSpd;
    vw1x *= scV; vw1y *= scV; vw1z *= scV;
  }
  // Midpoint world-frame position update
  st.pos[0] += 0.5 * (vw0x + vw1x) * dt;
  st.pos[1] += 0.5 * (vw0y + vw1y) * dt;
  st.pos[2] += 0.5 * (vw0z + vw1z) * dt;

  // Angular velocity & exact midpoint exponential-map quaternion integration
  let w1x = w0x + al0 * dt, w1y = w0y + al1 * dt, w1z = w0z + al2 * dt;
  const wSpd = Math.hypot(w1x, w1y, w1z);
  if (wSpd > 40.0) {
    st.clampCount++;
    const scW = 40.0 / wSpd;
    w1x *= scW; w1y *= scW; w1z *= scW;
  }
  const wmx = 0.5 * (w0x + w1x), wmy = 0.5 * (w0y + w1y), wmz = 0.5 * (w0z + w1z);
  const wmMag = Math.hypot(wmx, wmy, wmz);
  const halfAng = 0.5 * wmMag * dt;
  const dqw = Math.cos(halfAng);
  const dqScale = wmMag > 1e-10 ? (Math.sin(halfAng) / wmMag) : (0.5 * dt);
  const dqx = wmx * dqScale, dqy = wmy * dqScale, dqz = wmz * dqScale;
  const qx = st.quat[0], qy = st.quat[1], qz = st.quat[2], qw = st.quat[3];
  const nqx = qw * dqx + qx * dqw + qy * dqz - qz * dqy;
  const nqy = qw * dqy - qx * dqz + qy * dqw + qz * dqx;
  const nqz = qw * dqz + qx * dqy - qy * dqx + qz * dqw;
  const nqw = qw * dqw - qx * dqx - qy * dqy - qz * dqz;
  const qn = Math.hypot(nqx, nqy, nqz, nqw) || 1;
  st.quat[0] = nqx / qn; st.quat[1] = nqy / qn; st.quat[2] = nqz / qn; st.quat[3] = nqw / qn;

  // Re-express updated world velocity into updated body frame R_new^T
  quatToMat3(st.quat, R_w, 0);
  st.v0[0] = w1x; st.v0[1] = w1y; st.v0[2] = w1z;
  st.v0[3] = R_w[0] * vw1x + R_w[3] * vw1y + R_w[6] * vw1z;
  st.v0[4] = R_w[1] * vw1x + R_w[4] * vw1y + R_w[7] * vw1z;
  st.v0[5] = R_w[2] * vw1x + R_w[5] * vw1y + R_w[8] * vw1z;

  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    let qdd = st.qdd[j];
    if (qdd > 6000 || qdd < -6000) { st.clampCount++; qdd = qdd > 6000 ? 6000 : -6000; }
    let qdn = st.qd[j] + qdd * dt;
    if (qdn > 42 || qdn < -42) { st.clampCount++; qdn = qdn > 42 ? 42 : -42; }
    st.qd[j] = qdn;
    st.q[j] += qdn * dt;
  }

  st.time += dt;
  const surfPelv = sampleSurface ? sampleSurface(st.pos[0], st.pos[2]) : DEFAULT_SURF;
  const pelvClear = st.pos[1] - surfPelv.y;
  const upY = R_w[4]; // Evaluated from UPDATED post-integration orientation!
  const isDown = pelvClear < 0.46 || upY < 0.45;
  if (isDown) {
    st.fallen = true;
    st.fallTime += dt;
  } else if (st.fallen && !env?.recovering && pelvClear > 0.72 && upY > 0.78) {
    st.fallen = false;
    st.fallTime = 0;
  }
}

export function stepBipedTorqueControl(st, targetQ, env = null, controlDt = BIPED_CONTROL_DT) {
  const nSub = Math.max(1, Math.round(controlDt / BIPED_SUBSTEP_DT));
  const subDt = controlDt / nSub;
  const subEnv = env ? { ...env, dt: subDt } : { dt: subDt };
  let impL = 0, impR = 0, peakL = 0, peakR = 0;
  let impNF = 0, peakNF = 0, peakSC = 0, peakClip = 0;
  let anyFootL = false, anyFootR = false, anyPalmL = false, anyPalmR = false;
  for (let s = 0; s < nSub; s++) {
    stepBipedTorqueSubstep(st, targetQ, subEnv);
    impL += st.footForceL * subDt;
    impR += st.footForceR * subDt;
    if (st.footForceL > peakL) peakL = st.footForceL;
    if (st.footForceR > peakR) peakR = st.footForceR;
    impNF += st.nonFootContactForce * subDt;
    if (st.nonFootContactForce > peakNF) peakNF = st.nonFootContactForce;
    if (st.selfCollisionForce > peakSC) peakSC = st.selfCollisionForce;
    if (st.armTrunkClipForce > peakClip) peakClip = st.armTrunkClipForce;
    if (st.footContactL) anyFootL = true;
    if (st.footContactR) anyFootR = true;
    if (st.palmContactL) anyPalmL = true;
    if (st.palmContactR) anyPalmR = true;
  }
  st.footImpulseL = impL;
  st.footImpulseR = impR;
  st.footForceL = impL / controlDt;
  st.footForceR = impR / controlDt;
  st.footPeakForceL = peakL;
  st.footPeakForceR = peakR;
  st.footContactL = anyFootL;
  st.footContactR = anyFootR;
  st.palmContactL = anyPalmL;
  st.palmContactR = anyPalmR;
  st.nonFootContactForce = impNF / controlDt;
  st.nonFootPeakForce = peakNF;
  st.selfCollisionPeakForce = peakSC;
  st.armTrunkClipPeakForce = peakClip;
  updateBipedKinematics(st);
  return st;
}
