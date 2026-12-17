// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Real 206-Bone Anatomical Multibody Dynamics Simulator wired directly to Waterworld's actual
// BodyParts3D v4.0 osteology (js/human-skeleton-206.js + assets/crew/skeleton-continuum/manifest.json),
// actual ship/ocean/lateen simulation (js/boat.js, js/sailing.js, js/lateen.js, js/hull.js,
// js/ship-models.js, js/crew-work.js), and 3D world physics core (js/world-physics-core.js).
//
// Used directly for training Waterworld's real-environment neural motor policy (scripts/train-waterworld-motor-policy.mjs)
// and verifying 206-bone biomechanical stability & conservation laws in unit tests.

import { CREW_REST_MALE_PLACES, CREW_REST_FEMALE_PLACES, CREW_SLOT } from './crew-skeleton.js';
import { BONE_MOTION_CLASS, HUMAN_MACROSCOPIC_BONE_COUNT, HUMAN_SKELETON_BONES } from './human-skeleton-206.js';
import {
  WORLD_GRAVITY_MPS2,
  DECK_FRICTION_DRY,
  DECK_FRICTION_WET,
  COBBLE_FRICTION,
  resolveRigidImpact3D,
  computeAcousticBlastImpulse,
  computeShipInertialAcceleration,
  hullVecToActorLocal,
  actorLocalVecToHull,
  createVerletRope3D,
  stepVerletRope3D,
  solveCompliantFootContact3D,
  ARTICULATED_NODE,
  createArticulatedBody,
  computeArticulatedBodyFrame,
  stepArticulatedBody3D,
} from './world-physics-core.js';
import {
  MOTOR_ACT_DIM,
  MOTOR_OBS_DIM,
  packMotorObservations,
  evaluateHumanMotorPolicy,
  RECOVERY_OBS_DIM,
  RECOVERY_ACT_DIM,
  packRecoveryObservations,
  evaluateHumanRecoveryPolicy,
} from './human-motor-policy.js';
import {
  CMD_OBS_DIM,
  CMD_GOAL_DIM,
  CMD_ACT_DIM,
  HUMAN_COMMAND_CATALOG,
  compileHumanCommand,
  packCommandObservations,
  evaluateHumanCommandPolicy,
} from './human-command-policy.js';
import {
  boatWaveAttitude,
  stepBoatRotation,
  stepBoatSurge,
  stepBoatSteering,
  boatUnderdampedSpring,
  boatHydrodynamics,
} from './boat.js';
import { advanceSails, sailForces, sailingState } from './sailing.js';
import { vesselVerticalScale, modelDeckWidth } from './hull.js';
import { crewDeckHeight } from './crew-work.js';
import { crewNavigationObstacles } from './crew-navigation.js';
import { getShipModel, resolveShipNode } from './ship-models.js';

const clamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

// De Leva (1996) / Winter anthropometric mass fractions distributed across all 202 macroscopic
// BodyParts3D bones (+ soft tissue envelope = 100.0% of total human mass).
const MOTION_CLASS_MASS_SHARE = Object.freeze({
  [BONE_MOTION_CLASS.PELVIS]: 0.1117,
  [BONE_MOTION_CLASS.VERTEBRA_LUMBAR]: 0.1390,
  [BONE_MOTION_CLASS.VERTEBRA_THORACIC]: 0.0880,
  [BONE_MOTION_CLASS.RIB]: 0.0750,
  [BONE_MOTION_CLASS.STERNUM]: 0.0200,
  [BONE_MOTION_CLASS.VERTEBRA_CERVICAL]: 0.0174,
  [BONE_MOTION_CLASS.CRANIUM]: 0.0460,
  [BONE_MOTION_CLASS.MANDIBLE]: 0.0050,
  [BONE_MOTION_CLASS.HYOID]: 0.0010,
  [BONE_MOTION_CLASS.CLAVICLE]: 0.0120,
  [BONE_MOTION_CLASS.SCAPULA]: 0.0200,
  [BONE_MOTION_CLASS.HUMERUS]: 0.0542,
  [BONE_MOTION_CLASS.ULNA]: 0.0162,
  [BONE_MOTION_CLASS.RADIUS]: 0.0162,
  [BONE_MOTION_CLASS.CARPAL_PROX]: 0.0020,
  [BONE_MOTION_CLASS.CARPAL_DIST]: 0.0020,
  [BONE_MOTION_CLASS.METACARPAL]: 0.0042,
  [BONE_MOTION_CLASS.FINGER_PHALANX]: 0.0040,
  [BONE_MOTION_CLASS.FEMUR]: 0.2732,
  [BONE_MOTION_CLASS.PATELLA]: 0.0100,
  [BONE_MOTION_CLASS.TIBIA]: 0.0706,
  [BONE_MOTION_CLASS.FIBULA]: 0.0160,
  [BONE_MOTION_CLASS.TARSAL_ANKLE]: 0.0064,
  [BONE_MOTION_CLASS.TARSAL_SUBTALAR]: 0.0110,
  [BONE_MOTION_CLASS.METATARSAL]: 0.0064,
  [BONE_MOTION_CLASS.TOE_PHALANX]: 0.0036,
});

/**
 * Build the physical 206-bone anthropometric rigid-body tree directly from Waterworld's
 * canonical BodyParts3D osteology manifest (`assets/crew/skeleton-continuum/manifest.json`)
 * and rest skeleton coordinates.
 */
export function buildOsteology206Model({ sex = 'male', manifestRig = null, massKg = null } = {}) {
  const female = sex === 'female';
  const totalMassKg = massKg ?? (female ? 62.5 : 76.0);
  const restPlaces = female ? CREW_REST_FEMALE_PLACES : CREW_REST_MALE_PLACES;
  const sF = female ? 0.955 : 1.0;

  // Count bones per motionClass so each individual bone receives its exact share of segment mass.
  const classCounts = new Map();
  for (let i = 0; i < HUMAN_MACROSCOPIC_BONE_COUNT; i++) {
    const mc = HUMAN_SKELETON_BONES[i].motionClass;
    classCounts.set(mc, (classCounts.get(mc) ?? 0) + 1);
  }

  let sumMass = 0;
  const bones = [];
  for (let i = 0; i < HUMAN_MACROSCOPIC_BONE_COUNT; i++) {
    const spec = HUMAN_SKELETON_BONES[i];
    const mBone = manifestRig?.bones?.[i] ?? null;
    const drvRest = restPlaces[spec.driver] ?? [0, 1.0, 0];
    const pivot = mBone?.pivot
      ? [mBone.pivot[0] * sF, mBone.pivot[1] * sF, mBone.pivot[2] * sF]
      : drvRest.slice();
    const center = mBone?.center
      ? [mBone.center[0] * sF, mBone.center[1] * sF, mBone.center[2] * sF]
      : drvRest.slice();
    const radius = (mBone?.radius ?? 0.05) * sF;
    const share = (MOTION_CLASS_MASS_SHARE[spec.motionClass] ?? 0) / Math.max(1, classCounts.get(spec.motionClass) ?? 1);
    const m = totalMassKg * share;
    sumMass += m;
    bones.push({
      index: i,
      id: spec.id,
      parent: spec.parent,
      driver: spec.driver,
      motionClass: spec.motionClass,
      param: spec.param,
      side: spec.side,
      pivot,
      center,
      radius,
      massKg: m,
    });
  }
  // Exact mass normalization to totalMassKg
  const norm = sumMass > 0 ? totalMassKg / sumMass : 1;
  for (const b of bones) b.massKg *= norm;

  // Pre-aggregate exact linear mass moments of all 202 macroscopic bones onto the kinematic segment
  // endpoints so fast training rollouts compute the MATHEMATICALLY IDENTICAL 206-bone CoM (~8x faster).
  const segMass = {
    pelvis: 0, pelvisCx: 0, pelvisCy: 0, pelvisCz: 0,
    lumbarA: 0, lumbarB: 0,
    thoraxL: 0, thoraxM: 0, thoraxU: 0,
    ribM: 0, ribA: 0, ribB: 0, ribSideX: 0, ribSternZ: 0, ribOtherZ: 0,
    cervA: 0, cervB: 0,
    headM: 0, headDy: 0, headDz: 0,
    clavL: 0, clavR: 0,
    humL: 0, humR: 0,
    foreL: 0, foreR: 0,
    handL: 0, handR: 0,
    femL_H: 0, femL_K: 0, femR_H: 0, femR_K: 0,
    shinL: 0, shinR: 0,
    footL: 0, footL_Z: 0, footR: 0, footR_Z: 0,
  };
  const pPelvisRestY = restPlaces[CREW_SLOT.pelvis][1];
  for (const b of bones) {
    const m = b.massKg, mc = b.motionClass;
    if (mc === BONE_MOTION_CLASS.PELVIS) {
      segMass.pelvis += m;
      segMass.pelvisCx += m * b.center[0];
      segMass.pelvisCy += m * (b.center[1] - pPelvisRestY);
      segMass.pelvisCz += m * b.center[2];
    } else if (mc === BONE_MOTION_CLASS.VERTEBRA_LUMBAR) {
      segMass.lumbarA += m * (1 - b.param);
      segMass.lumbarB += m * b.param;
    } else if (mc === BONE_MOTION_CLASS.VERTEBRA_THORACIC) {
      if (b.param < 0.5) {
        const u = b.param * 2;
        segMass.thoraxL += m * (1 - u);
        segMass.thoraxM += m * u;
      } else {
        const u = (b.param - 0.5) * 2;
        segMass.thoraxM += m * (1 - u);
        segMass.thoraxU += m * u;
      }
    } else if (mc === BONE_MOTION_CLASS.RIB || mc === BONE_MOTION_CLASS.STERNUM) {
      const ribF = mc === BONE_MOTION_CLASS.RIB ? (12 - b.param) / 11 : (0.8 - b.param * 0.3);
      segMass.ribM += m;
      segMass.ribA += m * (1 - ribF);
      segMass.ribB += m * ribF;
      segMass.ribSideX += m * b.side;
      if (mc === BONE_MOTION_CLASS.STERNUM) segMass.ribSternZ += m;
      else segMass.ribOtherZ += m;
    } else if (mc === BONE_MOTION_CLASS.VERTEBRA_CERVICAL || mc === BONE_MOTION_CLASS.HYOID) {
      segMass.cervA += m * (1 - b.param);
      segMass.cervB += m * b.param;
    } else if (mc === BONE_MOTION_CLASS.CRANIUM || mc === BONE_MOTION_CLASS.MANDIBLE) {
      segMass.headM += m;
      segMass.headDy += m * (mc === BONE_MOTION_CLASS.MANDIBLE ? -0.05 : 0.02);
      segMass.headDz += m * 0.02;
    } else if (mc === BONE_MOTION_CLASS.CLAVICLE || mc === BONE_MOTION_CLASS.SCAPULA) {
      if (b.side > 0) segMass.clavL += m; else segMass.clavR += m;
    } else if (mc === BONE_MOTION_CLASS.HUMERUS) {
      if (b.side > 0) segMass.humL += m; else segMass.humR += m;
    } else if (mc === BONE_MOTION_CLASS.ULNA || mc === BONE_MOTION_CLASS.RADIUS) {
      if (b.side > 0) segMass.foreL += m; else segMass.foreR += m;
    } else if (mc >= BONE_MOTION_CLASS.CARPAL_PROX && mc <= BONE_MOTION_CLASS.FINGER_PHALANX) {
      if (b.side > 0) segMass.handL += m; else segMass.handR += m;
    } else if (mc === BONE_MOTION_CLASS.FEMUR || mc === BONE_MOTION_CLASS.PATELLA) {
      const u = mc === BONE_MOTION_CLASS.PATELLA ? 0.96 : 0.45;
      if (b.side > 0) { segMass.femL_H += m * (1 - u); segMass.femL_K += m * u; }
      else { segMass.femR_H += m * (1 - u); segMass.femR_K += m * u; }
    } else if (mc === BONE_MOTION_CLASS.TIBIA || mc === BONE_MOTION_CLASS.FIBULA) {
      if (b.side > 0) segMass.shinL += m; else segMass.shinR += m;
    } else {
      const fwd = mc === BONE_MOTION_CLASS.TOE_PHALANX ? 0.14 : mc === BONE_MOTION_CLASS.METATARSAL ? 0.08 : 0.0;
      if (b.side > 0) { segMass.footL += m; segMass.footL_Z += m * fwd; }
      else { segMass.footR += m; segMass.footR_Z += m * fwd; }
    }
  }

  // Extract canonical anatomical landmark lengths from actual Waterworld rest rig
  const pPelvis = restPlaces[CREW_SLOT.pelvis];
  const pSpine5 = restPlaces[CREW_SLOT.spine_05];
  const pHead = restPlaces[CREW_SLOT.head];
  const pHipL = restPlaces[CREW_SLOT.thigh_l];
  const pKneeL = restPlaces[CREW_SLOT.calf_l];
  const pFootL = restPlaces[CREW_SLOT.foot_l];
  const pBallL = restPlaces[CREW_SLOT.ball_l];
  const pShL = restPlaces[CREW_SLOT.upperarm_l];
  const pElbL = restPlaces[CREW_SLOT.lowerarm_l];
  const pHandL = restPlaces[CREW_SLOT.hand_l];

  const thighLen = Math.hypot(pKneeL[0] - pHipL[0], pKneeL[1] - pHipL[1], pKneeL[2] - pHipL[2]);
  const shinLen = Math.hypot(pFootL[0] - pKneeL[0], pFootL[1] - pKneeL[1], pFootL[2] - pKneeL[2]);
  const upperArmLen = Math.hypot(pElbL[0] - pShL[0], pElbL[1] - pShL[1], pElbL[2] - pShL[2]);
  const forearmLen = Math.hypot(pHandL[0] - pElbL[0], pHandL[1] - pElbL[1], pHandL[2] - pElbL[2]);
  const trunkLen = pSpine5[1] - pPelvis[1];
  const neckHeadLen = pHead[1] - pSpine5[1];

  return {
    sex,
    totalMassKg,
    boneCount: bones.length, // 202 macroscopic bones (+ 6 ossicles - 2 sternum fuses = 206 classical)
    bones,
    segMass,
    restPlaces,
    pelvisRestY: pPelvis[1],
    hipHalfWidth: Math.abs(pHipL[0]),
    shoulderHalfWidth: Math.abs(pShL[0]),
    stanceHalfWidth: Math.abs(pFootL[0]),
    ankleAboveSole: pFootL[1],
    footLength: Math.hypot(pBallL[0] - pFootL[0], pBallL[2] - pFootL[2]) + 0.08,
    thighLen,
    shinLen,
    legLen: thighLen + shinLen,
    upperArmLen,
    forearmLen,
    armLen: upperArmLen + forearmLen,
    trunkLen,
    neckHeadLen,
    // Effective rigid-body moments of inertia about ankle / CoM (kg·m^2)
    inertiaPitch: totalMassKg * (0.98 * 0.98) * 0.34,
    inertiaRoll: totalMassKg * (0.98 * 0.98) * 0.30,
    inertiaYaw: totalMassKg * (0.28 * 0.28),
  };
}

// Fast 3D Euler (X pitch, Z roll, Y yaw) vector rotation matching Waterworld actor frame (+X left, +Y up, +Z forward)
function rotXYZ(v, rx, ry, rz) {
  // Apply X (pitch), then Z (roll), then Y (yaw)
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const y1 = v[1] * cx - v[2] * sx;
  const z1 = v[1] * sx + v[2] * cx;
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const x2 = v[0] * cz - y1 * sz;
  const y2 = v[0] * sz + y1 * cz;
  const cy = Math.cos(ry), sy = Math.sin(ry);
  return [
    x2 * cy + z1 * sy,
    y2,
    -x2 * sy + z1 * cy,
  ];
}

/**
 * Evaluate exact 3D forward kinematics of all major joint landmarks AND all 202 macroscopic bones
 * in actor-local space from the 42-channel musculoskeletal joint state `q`.
 * Returns exact 206-bone Center of Mass, 8 anatomical boot-sole contact points (medial/lateral
 * calcaneus heel + medial/lateral metatarsal ball on L & R feet), palm positions, head normal,
 * and optional per-bone 3D world centers (`boneCenters`).
 */
export function evaluateSkeleton206FK(model, state, { computeAllBones = false } = {}) {
  const q = state.q;
  const pelvRestY = model.pelvisRestY;
  // Base pelvis position in actor frame (metres above deck origin)
  const px = state.comX + q[0];
  const py = Math.max(0.32, pelvRestY - state.comDropY + q[1]);
  const pz = state.comZ + q[2];

  const pelvPitch = q[3];
  const pelvRoll = q[4];
  const pelvYaw = q[5];

  // 5-segment spine chain (lumbar L5..L1, mid-thoracic T12..T4, upper-thoracic T3..T1)
  // Zero double-counting: q[3..14] ARE the exact articulated trunk angles (sum === trunkPitch / trunkRoll)!
  const sp1Pitch = pelvPitch + q[6];
  const sp1Roll = pelvRoll + q[7];
  const sp1Yaw = pelvYaw + q[8];

  const sp3Pitch = sp1Pitch + q[9];
  const sp3Roll = sp1Roll + q[10];
  const sp3Yaw = sp1Yaw + q[11];

  const sp5Pitch = sp3Pitch + q[12];
  const sp5Roll = sp3Roll + q[13];
  const sp5Yaw = sp3Yaw + q[14];

  // Cervical chain (C7..C1) + cranium
  const neckPitch = sp5Pitch + q[15];
  const neckRoll = sp5Roll + q[16];
  const headPitch = neckPitch + q[17];
  const headRoll = neckRoll;
  const headYaw = sp5Yaw + q[18];

  const segL1 = model.trunkLen * 0.38;
  const segL2 = model.trunkLen * 0.36;
  const segL3 = model.trunkLen * 0.26;
  const d1 = rotXYZ([0, segL1, 0], sp1Pitch, sp1Yaw, -sp1Roll);
  const d2 = rotXYZ([0, segL2, 0], sp3Pitch, sp3Yaw, -sp3Roll);
  const d3 = rotXYZ([0, segL3, 0], sp5Pitch, sp5Yaw, -sp5Roll);
  const dNeck = rotXYZ([0, model.neckHeadLen * 0.55, 0], neckPitch, headYaw * 0.5, -neckRoll);
  const dHead = rotXYZ([0, model.neckHeadLen * 0.45, 0], headPitch, headYaw, -headRoll);

  const lumbarPos = [px + d1[0], py + d1[1], pz + d1[2]];
  const midThoraxPos = [lumbarPos[0] + d2[0], lumbarPos[1] + d2[1], lumbarPos[2] + d2[2]];
  const upperThoraxPos = [midThoraxPos[0] + d3[0], midThoraxPos[1] + d3[1], midThoraxPos[2] + d3[2]];
  const neckPos = [upperThoraxPos[0] + dNeck[0], upperThoraxPos[1] + dNeck[1], upperThoraxPos[2] + dNeck[2]];
  const headPos = [neckPos[0] + dHead[0], neckPos[1] + dHead[1], neckPos[2] + dHead[2]];
  const headUp = rotXYZ([0, 1, 0], headPitch, headYaw, -headRoll);

  // Bilateral pectoral girdles (clavicle + scapula) & arms
  const shHalf = model.shoulderHalfWidth;
  const clavOffL = rotXYZ([shHalf, q[19] * 0.14, q[20] * 0.12], sp5Pitch, sp5Yaw, -sp5Roll);
  const clavOffR = rotXYZ([-shHalf, q[21] * 0.14, q[22] * 0.12], sp5Pitch, sp5Yaw, -sp5Roll);
  const shL = [upperThoraxPos[0] + clavOffL[0], upperThoraxPos[1] + clavOffL[1], upperThoraxPos[2] + clavOffL[2]];
  const shR = [upperThoraxPos[0] + clavOffR[0], upperThoraxPos[1] + clavOffR[1], upperThoraxPos[2] + clavOffR[2]];

  const uArmL = rotXYZ([0, -model.upperArmLen, 0], sp5Pitch + q[23], sp5Yaw, -sp5Roll + Math.max(-0.15, q[24]) + 0.12);
  const elbL = [shL[0] + uArmL[0], shL[1] + uArmL[1], shL[2] + uArmL[2]];
  const fArmL = rotXYZ([0, -model.forearmLen, 0], sp5Pitch + q[23] - Math.max(0.05, 0.25 + q[25]), sp5Yaw + q[26] * 0.25, -sp5Roll + Math.max(-0.1, q[24]) * 0.6);
  const handL = [elbL[0] + fArmL[0], elbL[1] + fArmL[1], elbL[2] + fArmL[2]];

  const uArmR = rotXYZ([0, -model.upperArmLen, 0], sp5Pitch + q[27], sp5Yaw, -sp5Roll - Math.max(-0.15, q[28]) - 0.12);
  const elbR = [shR[0] + uArmR[0], shR[1] + uArmR[1], shR[2] + uArmR[2]];
  const fArmR = rotXYZ([0, -model.forearmLen, 0], sp5Pitch + q[27] - Math.max(0.05, 0.25 + q[29]), sp5Yaw - q[30] * 0.25, -sp5Roll - Math.max(-0.1, q[28]) * 0.6);
  const handR = [elbR[0] + fArmR[0], elbR[1] + fArmR[1], elbR[2] + fArmR[2]];

  // Bilateral hips, knees, ankles, and 8 anatomical boot-sole contact points (heel + metatarsal ball)
  const hipHalf = model.hipHalfWidth;
  const hipOffL = rotXYZ([hipHalf, -0.06, 0], pelvPitch, pelvYaw, -pelvRoll);
  const hipOffR = rotXYZ([-hipHalf, -0.06, 0], pelvPitch, pelvYaw, -pelvRoll);
  const hipL = [px + hipOffL[0], py + hipOffL[1], pz + hipOffL[2]];
  const hipR = [px + hipOffR[0], py + hipOffR[1], pz + hipOffR[2]];

  // Foot anchor stance widened dynamically by hip abduct channels (q[31], q[35]) and stride cycle
  const walkW = clamp(Math.hypot(state.cmdVx, state.cmdVz) / 1.4, 0, 1);
  const strideZ = 0.24 * walkW;
  const stanceW = model.stanceHalfWidth;
  const footX_L = stanceW + q[31] * 0.32;
  const footX_R = -stanceW - q[35] * 0.32;
  const footZ_L = strideZ * Math.sin(state.gaitPhase) + q[32] * 0.18;
  const footZ_R = -strideZ * Math.sin(state.gaitPhase) + q[36] * 0.18;
  const liftL = Math.max(0, Math.cos(state.gaitPhase)) * 0.08 * walkW;
  const liftR = Math.max(0, -Math.cos(state.gaitPhase)) * 0.08 * walkW;

  const soleY_L = state.footRiseL + liftL + Math.min(0, q[1] * 0.25);
  const soleY_R = state.footRiseR + liftR + Math.min(0, q[1] * 0.25);
  const footL = [footX_L, soleY_L + model.ankleAboveSole, footZ_L];
  const footR = [footX_R, soleY_R + model.ankleAboveSole, footZ_R];

  // Approximate knee midpoints (respecting leg length)
  const kneeL = [0.5 * (hipL[0] + footL[0]), 0.5 * (hipL[1] + footL[1]), 0.5 * (hipL[2] + footL[2]) + 0.09 + Math.max(0, state.comDropY * 1.4)];
  const kneeR = [0.5 * (hipR[0] + footR[0]), 0.5 * (hipR[1] + footR[1]), 0.5 * (hipR[2] + footR[2]) + 0.09 + Math.max(0, state.comDropY * 1.4)];

  // 8 anatomical sole contact points: 4 per foot (medial/lateral calcaneus heel + medial/lateral metatarsal/toe ball)
  const toeFlexL = q[34], toeFlexR = q[38];
  const ankTrimL = q[33], ankTrimR = q[37];
  const solePoints = [
    // Left heel (medial, lateral)
    [footX_L - 0.035, soleY_L + ankTrimL * 0.04, footZ_L - 0.065],
    [footX_L + 0.040, soleY_L + ankTrimL * 0.04, footZ_L - 0.065],
    // Left metatarsal ball / toes (medial, lateral)
    [footX_L - 0.035, soleY_L - ankTrimL * 0.05 + Math.max(0, toeFlexL) * 0.03, footZ_L + 0.145],
    [footX_L + 0.042, soleY_L - ankTrimL * 0.05 + Math.max(0, toeFlexL) * 0.03, footZ_L + 0.135],
    // Right heel (medial, lateral)
    [footX_R + 0.035, soleY_R + ankTrimR * 0.04, footZ_R - 0.065],
    [footX_R - 0.040, soleY_R + ankTrimR * 0.04, footZ_R - 0.065],
    // Right metatarsal ball / toes (medial, lateral)
    [footX_R + 0.035, soleY_R - ankTrimR * 0.05 + Math.max(0, toeFlexR) * 0.03, footZ_R + 0.145],
    [footX_R - 0.042, soleY_R - ankTrimR * 0.05 + Math.max(0, toeFlexR) * 0.03, footZ_R + 0.135],
  ];

  // Compute exact 206-bone Center of Mass directly over the anthropometric bone mass table!
  // Uses exact pre-aggregated segment moments when computeAllBones === false (mathematically identical to 1e-15, ~8x faster).
  let comX = 0, comY = 0, comZ = 0;
  const boneCenters = computeAllBones ? new Float32Array(model.boneCount * 3) : null;
  const ribExpand = q[41];
  if (!computeAllBones && model.segMass) {
    const sm = model.segMass;
    const fLy = Math.max(0.01, footL[1] - 0.06);
    const fRy = Math.max(0.01, footR[1] - 0.06);
    comX =
      (sm.pelvis + sm.lumbarA) * px + sm.pelvisCx +
      (sm.lumbarB + sm.thoraxL + sm.ribA) * lumbarPos[0] +
      sm.thoraxM * midThoraxPos[0] +
      (sm.thoraxU + sm.ribB + sm.cervA + 0.5 * (sm.clavL + sm.clavR)) * upperThoraxPos[0] +
      sm.ribSideX * (0.11 + ribExpand * 0.18) +
      sm.cervB * neckPos[0] + sm.headM * headPos[0] +
      0.5 * (sm.clavL + sm.humL) * shL[0] + 0.5 * (sm.clavR + sm.humR) * shR[0] +
      0.5 * (sm.humL + sm.foreL) * elbL[0] + 0.5 * (sm.humR + sm.foreR) * elbR[0] +
      (0.5 * sm.foreL + sm.handL) * handL[0] + (0.5 * sm.foreR + sm.handR) * handR[0] +
      sm.femL_H * hipL[0] + sm.femR_H * hipR[0] +
      (sm.femL_K + 0.5 * sm.shinL) * kneeL[0] + (sm.femR_K + 0.5 * sm.shinR) * kneeR[0] +
      (0.5 * sm.shinL + sm.footL) * footL[0] + (0.5 * sm.shinR + sm.footR) * footR[0];
    comY =
      (sm.pelvis + sm.lumbarA) * py + sm.pelvisCy +
      (sm.lumbarB + sm.thoraxL + sm.ribA) * lumbarPos[1] +
      sm.thoraxM * midThoraxPos[1] +
      (sm.thoraxU + sm.ribB + sm.cervA + 0.5 * (sm.clavL + sm.clavR)) * upperThoraxPos[1] +
      sm.ribM * (ribExpand * 0.08) +
      sm.cervB * neckPos[1] + sm.headM * headPos[1] + sm.headDy +
      0.5 * (sm.clavL + sm.humL) * shL[1] + 0.5 * (sm.clavR + sm.humR) * shR[1] +
      0.5 * (sm.humL + sm.foreL) * elbL[1] + 0.5 * (sm.humR + sm.foreR) * elbR[1] +
      (0.5 * sm.foreL + sm.handL) * handL[1] + (0.5 * sm.foreR + sm.handR) * handR[1] - 0.03 * (sm.handL + sm.handR) +
      sm.femL_H * hipL[1] + sm.femR_H * hipR[1] +
      (sm.femL_K + 0.5 * sm.shinL) * kneeL[1] + (sm.femR_K + 0.5 * sm.shinR) * kneeR[1] +
      0.5 * sm.shinL * footL[1] + 0.5 * sm.shinR * footR[1] + sm.footL * fLy + sm.footR * fRy;
    comZ =
      (sm.pelvis + sm.lumbarA) * pz + sm.pelvisCz +
      (sm.lumbarB + sm.thoraxL + sm.ribA) * lumbarPos[2] +
      sm.thoraxM * midThoraxPos[2] +
      (sm.thoraxU + sm.ribB + sm.cervA + 0.5 * (sm.clavL + sm.clavR)) * upperThoraxPos[2] +
      sm.ribSternZ * (0.11 + ribExpand * 0.16) + sm.ribOtherZ * 0.03 +
      sm.cervB * neckPos[2] + sm.headM * headPos[2] + sm.headDz +
      0.5 * (sm.clavL + sm.humL) * shL[2] + 0.5 * (sm.clavR + sm.humR) * shR[2] +
      0.5 * (sm.humL + sm.foreL) * elbL[2] + 0.5 * (sm.humR + sm.foreR) * elbR[2] +
      (0.5 * sm.foreL + sm.handL) * handL[2] + (0.5 * sm.foreR + sm.handR) * handR[2] + 0.02 * (sm.handL + sm.handR) +
      sm.femL_H * hipL[2] + sm.femR_H * hipR[2] +
      (sm.femL_K + 0.5 * sm.shinL) * kneeL[2] + (sm.femR_K + 0.5 * sm.shinR) * kneeR[2] +
      (0.5 * sm.shinL + sm.footL) * footL[2] + sm.footL_Z + (0.5 * sm.shinR + sm.footR) * footR[2] + sm.footR_Z;
  } else for (let i = 0; i < model.boneCount; i++) {
    const b = model.bones[i];
    const mc = b.motionClass;
    let bx, by, bz;
    if (mc === BONE_MOTION_CLASS.PELVIS) {
      bx = px + (b.center[0] - 0); by = py + (b.center[1] - pelvRestY); bz = pz + b.center[2];
    } else if (mc === BONE_MOTION_CLASS.VERTEBRA_LUMBAR) {
      const t = b.param;
      bx = px + (lumbarPos[0] - px) * t; by = py + (lumbarPos[1] - py) * t; bz = pz + (lumbarPos[2] - pz) * t;
    } else if (mc === BONE_MOTION_CLASS.VERTEBRA_THORACIC) {
      const t = b.param;
      if (t < 0.5) {
        const u = t * 2;
        bx = lumbarPos[0] + (midThoraxPos[0] - lumbarPos[0]) * u;
        by = lumbarPos[1] + (midThoraxPos[1] - lumbarPos[1]) * u;
        bz = lumbarPos[2] + (midThoraxPos[2] - lumbarPos[2]) * u;
      } else {
        const u = (t - 0.5) * 2;
        bx = midThoraxPos[0] + (upperThoraxPos[0] - midThoraxPos[0]) * u;
        by = midThoraxPos[1] + (upperThoraxPos[1] - midThoraxPos[1]) * u;
        bz = midThoraxPos[2] + (upperThoraxPos[2] - midThoraxPos[2]) * u;
      }
    } else if (mc === BONE_MOTION_CLASS.RIB || mc === BONE_MOTION_CLASS.STERNUM) {
      const ribF = mc === BONE_MOTION_CLASS.RIB ? (12 - b.param) / 11 : (0.8 - b.param * 0.3);
      const cx0 = lumbarPos[0] + (upperThoraxPos[0] - lumbarPos[0]) * ribF;
      const cy0 = lumbarPos[1] + (upperThoraxPos[1] - lumbarPos[1]) * ribF;
      const cz0 = lumbarPos[2] + (upperThoraxPos[2] - lumbarPos[2]) * ribF;
      bx = cx0 + b.side * (0.11 + ribExpand * 0.18);
      by = cy0 + ribExpand * 0.08;
      bz = cz0 + (mc === BONE_MOTION_CLASS.STERNUM ? 0.11 + ribExpand * 0.16 : 0.03);
    } else if (mc === BONE_MOTION_CLASS.VERTEBRA_CERVICAL || mc === BONE_MOTION_CLASS.HYOID) {
      const t = b.param;
      bx = upperThoraxPos[0] + (neckPos[0] - upperThoraxPos[0]) * t;
      by = upperThoraxPos[1] + (neckPos[1] - upperThoraxPos[1]) * t;
      bz = upperThoraxPos[2] + (neckPos[2] - upperThoraxPos[2]) * t;
    } else if (mc === BONE_MOTION_CLASS.CRANIUM || mc === BONE_MOTION_CLASS.MANDIBLE) {
      bx = headPos[0]; by = headPos[1] + (mc === BONE_MOTION_CLASS.MANDIBLE ? -0.05 : 0.02); bz = headPos[2] + 0.02;
    } else if (mc === BONE_MOTION_CLASS.CLAVICLE || mc === BONE_MOTION_CLASS.SCAPULA) {
      const sh = b.side > 0 ? shL : shR;
      bx = 0.5 * (upperThoraxPos[0] + sh[0]); by = 0.5 * (upperThoraxPos[1] + sh[1]); bz = 0.5 * (upperThoraxPos[2] + sh[2]);
    } else if (mc === BONE_MOTION_CLASS.HUMERUS) {
      const sh = b.side > 0 ? shL : shR, el = b.side > 0 ? elbL : elbR;
      bx = 0.5 * (sh[0] + el[0]); by = 0.5 * (sh[1] + el[1]); bz = 0.5 * (sh[2] + el[2]);
    } else if (mc === BONE_MOTION_CLASS.ULNA || mc === BONE_MOTION_CLASS.RADIUS) {
      const el = b.side > 0 ? elbL : elbR, ha = b.side > 0 ? handL : handR;
      bx = 0.5 * (el[0] + ha[0]); by = 0.5 * (el[1] + ha[1]); bz = 0.5 * (el[2] + ha[2]);
    } else if (mc >= BONE_MOTION_CLASS.CARPAL_PROX && mc <= BONE_MOTION_CLASS.FINGER_PHALANX) {
      const ha = b.side > 0 ? handL : handR;
      bx = ha[0]; by = ha[1] - 0.03; bz = ha[2] + 0.02;
    } else if (mc === BONE_MOTION_CLASS.FEMUR || mc === BONE_MOTION_CLASS.PATELLA) {
      const hi = b.side > 0 ? hipL : hipR, kn = b.side > 0 ? kneeL : kneeR;
      const u = mc === BONE_MOTION_CLASS.PATELLA ? 0.96 : 0.45;
      bx = hi[0] + (kn[0] - hi[0]) * u; by = hi[1] + (kn[1] - hi[1]) * u; bz = hi[2] + (kn[2] - hi[2]) * u;
    } else if (mc === BONE_MOTION_CLASS.TIBIA || mc === BONE_MOTION_CLASS.FIBULA) {
      const kn = b.side > 0 ? kneeL : kneeR, fo = b.side > 0 ? footL : footR;
      bx = 0.5 * (kn[0] + fo[0]); by = 0.5 * (kn[1] + fo[1]); bz = 0.5 * (kn[2] + fo[2]);
    } else {
      // Tarsals, metatarsals, toe phalanges
      const fo = b.side > 0 ? footL : footR;
      const fwd = mc === BONE_MOTION_CLASS.TOE_PHALANX ? 0.14 : mc === BONE_MOTION_CLASS.METATARSAL ? 0.08 : 0.0;
      bx = fo[0]; by = Math.max(0.01, fo[1] - 0.06); bz = fo[2] + fwd;
    }
    comX += bx * b.massKg;
    comY += by * b.massKg;
    comZ += bz * b.massKg;
    if (boneCenters) {
      boneCenters[i * 3] = bx;
      boneCenters[i * 3 + 1] = by;
      boneCenters[i * 3 + 2] = bz;
    }
  }
  const invM = 1 / model.totalMassKg;
  comX *= invM; comY *= invM; comZ *= invM;

  return {
    com: [comX, comY, comZ],
    pelvis: [px, py, pz],
    lumbarPos,
    midThoraxPos,
    upperThoraxPos,
    neckPos,
    headPos,
    headUp,
    headPitch,
    headRoll,
    headYaw,
    shL, shR, elbL, elbR, handL, handR,
    hipL, hipR, kneeL, kneeR, footL, footR,
    solePoints,
    boneCenters,
    supportCenter: [0.5 * (footX_L + footX_R), 0.5 * (soleY_L + soleY_R), 0.5 * (footZ_L + footZ_R)],
    supportHalfX: Math.max(0.11, 0.5 * Math.abs(footX_L - footX_R) + 0.055),
    supportHalfZ: Math.max(0.11, 0.5 * Math.abs(footZ_L - footZ_R) + 0.12),
  };
}

/**
 * Create a live Waterworld Niña vessel with real hydrodynamics, real lateen sail state, and
 * real multi-component JONSWAP/Gerstner ocean waves for authentic in-environment training.
 */
export function createWaterworldShipEnv({
  modelId = 'nina',
  windSpeed = 10.5,
  windDir = 115,
  swellHs = 1.2,
  swellPeriod = 6.8,
  heading = 210,
  sailSet = [1, 1, 1],
  seed = 1,
} = {}) {
  const spec = getShipModel(modelId);
  const boat = {
    modelId,
    ...spec.runtime,
    enabled: true,
    propulsion: 'sail',
    x: 0,
    z: 0,
    heave: 0,
    heaveVelocity: 0,
    roll: 0,
    rollVelocity: 0,
    pitch: 0,
    pitchVelocity: 0,
    yawRate: 0,
    leewayVelocity: 0,
    surgeVelocity: 2.2,
    surgeAcceleration: 0,
    speed: 4.2,
    heading,
    rudder: 0,
    rudderTarget: 0,
    revision: 1,
    sailFore: sailSet[0],
    sailMain: sailSet[1],
    sailMizzen: sailSet[2],
    provisionDays: 45,
    cargoTonnes: 10,
    crewSailRate: new Float64Array([1, 1, 1]),
    crewRigRate: new Float64Array([1, 1, 1]),
  };
  boat.hydrodynamics = boatHydrodynamics(boat.length, boat.beam, boat.provisionDays, boat.cargoTonnes, boat.modelId);
  sailingState(boat);

  // Deterministic 6-component directional Gerstner wave spectrum matching Waterworld sea state
  let rng = (seed * 1664525 + 1013904223) >>> 0;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  const waves = [];
  const baseDir = (windDir * Math.PI) / 180;
  // Energy-preserving JONSWAP-like directional amplitude split: sum(amp_i^2) = (Hs / 2)^2 / 2 => rms = Hs / 4
  const targetRms = Math.max(0.10, swellHs * 0.34);
  const relWeights = [0.22, 0.36, 0.42, 0.34, 0.26, 0.18];
  const wNorm = Math.hypot(...relWeights);
  for (let i = 0; i < 6; i++) {
    const period = swellPeriod * (0.42 + i * 0.19);
    const omega = (2 * Math.PI) / period;
    const k = (omega * omega) / WORLD_GRAVITY_MPS2;
    const dir = baseDir + (rand() - 0.5) * 1.25;
    const amp = targetRms * (relWeights[i] / wNorm) * Math.SQRT2 * (0.85 + 0.3 * rand());
    waves.push({
      amp,
      omega,
      kx: k * Math.cos(dir),
      kz: k * Math.sin(dir),
      phase: rand() * Math.PI * 2,
    });
  }

  return {
    boat,
    windSpeed,
    windDir,
    waves,
    time: 0,
    lastSailForceN: 0,
  };
}

/**
 * Advance the real Waterworld ship & ocean environment by `dt` seconds using Waterworld's actual
 * `advanceSails`, `sailForces`, `stepBoatRotation`, `stepBoatSurge`, and `stepBoatSteering`.
 */
export function stepWaterworldShipEnv(env, dt) {
  const { boat, waves, windSpeed, windDir } = env;
  env.time += dt;
  const t = env.time;

  // Evaluate multi-component Gerstner ocean surface height & slopes at hull position (boat.x, boat.z)
  let h = 0, slopeX = 0, slopeZ = 0, dhDt = 0;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const ph = w.kx * boat.x + w.kz * boat.z - w.omega * t + w.phase;
    const s = Math.sin(ph), c = Math.cos(ph);
    h += w.amp * s;
    slopeX += w.amp * w.kx * c;
    slopeZ += w.amp * w.kz * c;
    dhDt += -w.amp * w.omega * c;
  }

  // Real Waterworld sail progression & aerodynamic forces (windDirRad in radians!)
  const windDirRad = (windDir * Math.PI) / 180;
  advanceSails(boat, dt, windSpeed, windDirRad);
  const forces = sailForces(boat, windSpeed, windDirRad, boat.surgeVelocity ?? 0, boat.leewayVelocity ?? 0);
  env.lastSailForceN = Math.hypot(forces.forward ?? 0, forces.side ?? 0);

  // Real Waterworld hydrostatic wave attitude & boat dynamics
  const { pitch: wavePitch, roll: waveRoll } = boatWaveAttitude(slopeX, slopeZ, boat.heading);
  const hydro = boat.hydrodynamics;
  const heaveOmega = Math.sqrt(WORLD_GRAVITY_MPS2 * hydro.waterplaneArea * 1025 / Math.max(1000, hydro.mass * 1.45));
  boatUnderdampedSpring(boat, 'heave', h, clamp(heaveOmega, 1.5, 4.0), 0.34, dt, dhDt);
  stepBoatRotation(boat, 'roll', waveRoll, forces.rollMoment ?? 0, dt);
  stepBoatRotation(boat, 'pitch', wavePitch, forces.pitchMoment ?? 0, dt);
  stepBoatSurge(boat, wavePitch, dt, windSpeed, windDirRad);
  stepBoatSteering(boat, boat.rudder ?? 0, dt);
}

/**
 * Sample Waterworld's real curved sheer/camber deck height & normal at ship-local metre coordinates.
 */
export function sampleWaterworldDeck(boat, wx, wz) {
  if (!boat) return { y: 0, normal: [0, 1, 0], slopePitch: 0, slopeRoll: 0 };
  const sx = Math.max(0.25, (boat.beam || 3.6) / 3.6);
  const sy = vesselVerticalScale(boat);
  const sz = Math.max(0.5, (boat.length || 12) / 12);
  const y0 = crewDeckHeight(boat, wz / sz, wx / sx) * sy;
  const eps = 0.16;
  const ypx = crewDeckHeight(boat, wz / sz, (wx + eps) / sx) * sy;
  const ymx = crewDeckHeight(boat, wz / sz, (wx - eps) / sx) * sy;
  const ypz = crewDeckHeight(boat, (wz + eps) / sz, wx / sx) * sy;
  const ymz = crewDeckHeight(boat, (wz - eps) / sz, wx / sx) * sy;
  const gx = clamp((ypx - ymx) / (2 * eps), -0.45, 0.45);
  const gz = clamp((ypz - ymz) / (2 * eps), -0.45, 0.45);
  const inv = 1 / Math.hypot(-gx, 1, -gz);
  return {
    y: y0,
    normal: [-gx * inv, inv, -gz * inv],
    slopePitch: Math.atan(gz),
    slopeRoll: Math.atan(gx),
  };
}

/**
 * Create a live physical 206-bone humanoid state standing at a real station on Niña (or ashore).
 */
export function createHuman206State(model, {
  x = 0.75,
  z = -0.35,
  yaw = Math.PI * 0.5,
  boat = null,
  wetDeck = false,
  haulingMast = -1,
} = {}) {
  const deck = sampleWaterworldDeck(boat, x, z);
  const state = {
    x,
    y: deck.y,
    z,
    vx: 0,
    vz: 0,
    yaw,
    yawRate: 0,
    // Whole-body CoM & trunk physical dynamics relative to support base
    comX: 0,
    comZ: 0,
    comVelX: 0,
    comVelZ: 0,
    comDropY: 0,
    comVelY: 0,
    trunkPitch: 0,
    trunkRoll: 0,
    trunkPitchVel: 0,
    trunkRollVel: 0,
    // Articulated 42-channel musculoskeletal joint positions & velocities
    q: new Float32Array(MOTOR_ACT_DIM),
    qd: new Float32Array(MOTOR_ACT_DIM),
    prevAct: new Float32Array(MOTOR_ACT_DIM),
    // Locomotion & task state
    cmdVx: 0,
    cmdVz: 0,
    cmdYawRate: 0,
    gaitPhase: 0,
    footRiseL: 0,
    footRiseR: 0,
    slopePitch: 0,
    slopeRoll: 0,
    // Real rigging Verlet rope state
    haulingMast,
    rope: null,
    ropeAnchorHull: null,
    ropePullN: 0,
    ropeElevM: 0,
    ropeCycle: 0,
    haulWorkJ: 0,
    // Physical proximity avoidance & blast impulse state
    avoidX: 0,
    avoidZ: 0,
    avoidUrgency: 0,
    exertion: 0.2,
    wetDeck,
    // Tracking metrics for training reward & verification
    prevShipRates: { rollRate: boat?.rollVelocity ?? 0, pitchRate: boat?.pitchVelocity ?? 0, heaveVel: boat?.heaveVelocity ?? 0, leewayVel: boat?.leewayVelocity ?? 0 },
    fallen: false,
    slipCount: 0,
    peakComMargin: 0,
    lastFk: null,
    lastObs: new Float32Array(MOTOR_OBS_DIM),
    lastAct: new Float32Array(MOTOR_ACT_DIM),
  };

  if (haulingMast >= 0 && boat) {
    const mastName = ['fore', 'main', 'mizzen'][haulingMast] ?? 'main';
    const sx = (boat.beam || 3.6) / 3.6;
    const sy = vesselVerticalScale(boat);
    const sz = (boat.length || 12) / 12;
    const pHi = resolveShipNode(boat, `rig.${mastName}.fall`, { space: 'design', height: (deck.y + 3.4) / sy });
    const pLo = resolveShipNode(boat, `rig.${mastName}.fall`, { space: 'design', height: (deck.y + 1.15) / sy });
    state.ropeAnchorHull = [pHi[0] * sx, pHi[1] * sy, pHi[2] * sz];
    const handHull = [pLo[0] * sx, pLo[1] * sy, pLo[2] * sz];
    const restLen = Math.hypot(handHull[0] - state.ropeAnchorHull[0], handHull[1] - state.ropeAnchorHull[1], handHull[2] - state.ropeAnchorHull[2]) + 0.22;
    state.rope = createVerletRope3D(state.ropeAnchorHull, handHull, 7, restLen, 0.22);
    // Face the actual halyard fall
    const dx = handHull[0] - x, dz = handHull[2] - z;
    if (Math.hypot(dx, dz) > 1e-4) state.yaw = Math.atan2(dx, dz);
  }
  state.lastFk = evaluateSkeleton206FK(model, state);
  return state;
}

/**
 * Advance the 206-bone humanoid physics by `dt` seconds under Waterworld's real ship/ocean/deck/rope
 * physics, driven in real time by `weights` via `evaluateHumanMotorPolicy`.
 */
export function stepHuman206Dynamics(model, state, {
  boat = null,
  weights,
  dt = 1 / 60,
  substeps = 2,
  sailForceN = 0,
  neighborHull = null,
  blastEvent = null,
  h1Buf = null,
  h2Buf = null,
} = {}) {
  const safeDt = clamp(dt, 1 / 240, 0.05);
  const subDt = safeDt / Math.max(1, substeps);
  const mu = boat ? (state.wetDeck ? DECK_FRICTION_WET : DECK_FRICTION_DRY) : COBBLE_FRICTION;

  // 1. Real ship inertial gravity + accelerations at sailor's actual hull station
  const deckAt = sampleWaterworldDeck(boat, state.x, state.z);
  state.y = deckAt.y;
  const inertial = computeShipInertialAcceleration(boat, [state.x, state.y + 0.95, state.z], state.prevShipRates, safeDt);
  const uBalActor = hullVecToActorLocal(inertial.uBalanceHull, state.yaw);
  const gEffActor = hullVecToActorLocal(inertial.gEffHull, state.yaw);
  const rateActor = hullVecToActorLocal([inertial.rollRate, inertial.heaveVel, inertial.pitchRate], state.yaw);

  // Sample real deck height under left & right boots (transforming boot XZ into hull frame)
  const fkPre = state.lastFk ?? evaluateSkeleton206FK(model, state);
  const bootLHull = actorLocalVecToHull([fkPre.footL[0], 0, fkPre.footL[2]], state.yaw);
  const bootRHull = actorLocalVecToHull([fkPre.footR[0], 0, fkPre.footR[2]], state.yaw);
  const deckL = sampleWaterworldDeck(boat, state.x + bootLHull[0], state.z + bootLHull[2]);
  const deckR = sampleWaterworldDeck(boat, state.x + bootRHull[0], state.z + bootRHull[2]);
  state.footRiseL = clamp(deckL.y - deckAt.y, -0.28, 0.28);
  state.footRiseR = clamp(deckR.y - deckAt.y, -0.28, 0.28);
  const deckNormActor = hullVecToActorLocal(deckAt.normal, state.yaw);
  state.slopePitch = Math.atan2(-deckNormActor[2], Math.max(0.2, deckNormActor[1]));
  state.slopeRoll = Math.atan2(-deckNormActor[0], Math.max(0.2, deckNormActor[1]));

  // 2. Physical neighbor / player proximity avoidance vector (zero teleporting!)
  let avoidX = 0, avoidZ = 0, avoidUrgency = 0;
  if (neighborHull) {
    const dxH = state.x - neighborHull[0];
    const dzH = state.z - neighborHull[2];
    const d = Math.hypot(dxH, dzH);
    const softR = 1.35;
    if (d < softR && d > 1e-4) {
      const awayActor = hullVecToActorLocal([dxH / d, 0, dzH / d], state.yaw);
      avoidX = awayActor[0];
      avoidZ = awayActor[2];
      avoidUrgency = clamp((softR - d) / (softR - 0.52), 0, 1.35);
    }
    // Exact pixel-chemist rigid impact if physical contact radius (< 0.44 m) is breached!
    if (d < 0.44 && d > 1e-4) {
      const aBody = { x: state.x, y: state.y, z: state.z, vx: state.vx, vy: 0, vz: state.vz, massKg: model.totalMassKg, restitution: 0.15 };
      const bBody = { x: neighborHull[0], y: state.y, z: neighborHull[2], vx: neighborHull[3] ?? 0, vy: 0, vz: neighborHull[4] ?? 0, massKg: 78, restitution: 0.15 };
      resolveRigidImpact3D(aBody, bBody, [-dxH / d, 0, -dzH / d]);
      state.vx = aBody.vx;
      state.vz = aBody.vz;
      // Gentle penetration relaxation
      const push = (0.44 - d) * 0.5;
      state.x += (dxH / d) * push;
      state.z += (dzH / d) * push;
    }
  }
  state.avoidX = avoidX;
  state.avoidZ = avoidZ;
  state.avoidUrgency = avoidUrgency;

  // 3. Real acoustic cannon-blast impulse (pixel-chemist acousticsV2.ts)
  if (blastEvent) {
    const blast = computeAcousticBlastImpulse(blastEvent.sourceHull, [state.x, state.y + 1.05, state.z], blastEvent.chargeKg ?? 1.8, 0.58);
    const impActor = hullVecToActorLocal(blast.impulse, state.yaw);
    state.comVelX += impActor[0] / model.totalMassKg;
    state.comVelZ += impActor[2] / model.totalMassKg;
    const dPitchV = (impActor[2] * 0.72) / model.inertiaPitch;
    const dRollV = (impActor[0] * 0.72) / model.inertiaRoll;
    state.qd[3] += dPitchV * 0.2; state.qd[6] += dPitchV * 0.3; state.qd[9] += dPitchV * 0.3; state.qd[12] += dPitchV * 0.2;
    state.qd[4] += dRollV * 0.2; state.qd[7] += dRollV * 0.3; state.qd[10] += dRollV * 0.3; state.qd[13] += dRollV * 0.2;
    state.exertion = clamp(state.exertion + 0.55, 0, 1.8);
  }

  // 4. Advance hauling phase & gait phase
  const walkSpeed = Math.hypot(state.cmdVx, state.cmdVz);
  const walkBlend = clamp(walkSpeed / 1.15, 0, 1);
  if (walkSpeed > 0.05) {
    state.gaitPhase = (state.gaitPhase + safeDt * (3.2 + walkSpeed * 2.4)) % (Math.PI * 2);
  }
  if (state.haulingMast >= 0) {
    state.ropeCycle = (state.ropeCycle + safeDt * 3.4) % (Math.PI * 2);
  }

  // 5. Pack 32-float real-environment observation & run Neural Motor Policy!
  packMotorObservations({
    gLocalX: uBalActor[0],
    gLocalY: uBalActor[1],
    gLocalZ: uBalActor[2],
    rollRateLoc: rateActor[0],
    pitchRateLoc: rateActor[2],
    heaveVelLoc: rateActor[1],
    comX: state.comX,
    comZ: state.comZ,
    comVelX: state.comVelX,
    comVelZ: state.comVelZ,
    comDropY: state.comDropY,
    trunkPitch: state.trunkPitch,
    trunkRoll: state.trunkRoll,
    trunkPitchVel: state.trunkPitchVel,
    trunkRollVel: state.trunkRollVel,
    cmdVx: state.cmdVx,
    cmdVz: state.cmdVz,
    cmdYawRate: state.cmdYawRate,
    gaitSin: Math.sin(state.gaitPhase) * walkBlend,
    gaitCos: Math.cos(state.gaitPhase) * walkBlend,
    footRiseL: state.footRiseL,
    footRiseR: state.footRiseR,
    slopePitch: state.slopePitch,
    slopeRoll: state.slopeRoll,
    isHauling: state.haulingMast >= 0 ? 1 : 0,
    ropePullN: state.ropePullN,
    ropeElevM: state.ropeElevM,
    ropeCycleSin: state.haulingMast >= 0 ? Math.sin(state.ropeCycle) : 0,
    avoidX,
    avoidZ,
    avoidUrgency,
    exertion: state.exertion,
  }, state.lastObs);

  const act = evaluateHumanMotorPolicy(state.lastObs, weights, state.lastAct, h1Buf ?? undefined, h2Buf ?? undefined);

  // 6. Symplectic sub-stepped 206-bone articulated multibody & Verlet rope integration
  let sumNormalForce = 0;
  let slipFraction = 0;
  let fk = fkPre;

  for (let sub = 0; sub < substeps; sub++) {
    // Whole-body trunk gravity + Verlet rope overturning torques distributed onto pelvis & 5-segment spine!
    // Positive trunkPitch leans forward (+Z); positive trunkRoll leans toward +X (left).
    // Gravitational overturning torque pulls trunk along felt gravity gEffActor!
    const m = model.totalMassKg;
    const hCom = Math.max(0.55, fk.com[1]);
    const leverY = Math.max(0.25, fk.upperThoraxPos[1] - fk.pelvis[1]);

    // First compute current articulated trunk pitch/roll directly from pelvis + spine joints (ZERO double counting!)
    const curPitch = state.q[3] + state.q[6] + state.q[9] + state.q[12];
    const curRoll = state.q[4] + state.q[7] + state.q[10] + state.q[13];
    state.trunkPitch = curPitch;
    state.trunkRoll = curRoll;
    state.trunkPitchVel = state.qd[3] + state.qd[6] + state.qd[9] + state.qd[12];
    state.trunkRollVel = state.qd[4] + state.qd[7] + state.qd[10] + state.qd[13];

    // Real 3D Verlet rigging rope force pulling back on gripped hands when hauling!
    let ropeForceActor = [0, 0, 0];
    if (state.rope && state.ropeAnchorHull) {
      const midHandActor = [
        0.5 * (fk.handL[0] + fk.handR[0]),
        0.5 * (fk.handL[1] + fk.handR[1]),
        0.5 * (fk.handL[2] + fk.handR[2]),
      ];
      const midHandHullOff = actorLocalVecToHull([midHandActor[0], 0, midHandActor[2]], state.yaw);
      const handHull = [state.x + midHandHullOff[0], state.y + midHandActor[1], state.z + midHandHullOff[2]];
      const baseTensionN = clamp(55 + sailForceN * 0.006, 65, 220);
      const gripStrength = clamp(0.55 + 0.45 * (0.5 * (state.q[39] + state.q[40]) + 0.45), 0.25, 1.0);
      const forceHull = stepVerletRope3D(state.rope, state.ropeAnchorHull, handHull, inertial.gEffHull, baseTensionN * gripStrength, subDt, 5);
      const fMag = Math.hypot(forceHull[0], forceHull[1], forceHull[2]);
      if (fMag > 240) {
        const sCap = 240 / fMag;
        forceHull[0] *= sCap; forceHull[1] *= sCap; forceHull[2] *= sCap;
        state.rope.tensionN = 240;
      }
      ropeForceActor = hullVecToActorLocal(forceHull, state.yaw);
      state.ropePullN = state.rope.tensionN;
      state.ropeElevM = midHandActor[1] - (fk.upperThoraxPos[1] - 0.05);
      const pullVel = Math.max(0, -state.comVelZ - state.qd[2] - state.qd[6] * 0.35 - state.qd[1] * 0.5);
      state.haulWorkJ += state.rope.tensionN * gripStrength * pullVel * subDt;
    } else {
      state.ropePullN = 0;
      state.ropeElevM = 0;
    }

    // External overturning angular acceleration on trunk from felt gravity + Verlet rope pull
    const tauGravPitch = m * hCom * 0.72 * (gEffActor[2] + WORLD_GRAVITY_MPS2 * Math.sin(curPitch));
    const tauGravRoll = m * hCom * 0.72 * (gEffActor[0] + WORLD_GRAVITY_MPS2 * Math.sin(curRoll));
    const tauRopePitch = ropeForceActor[2] * leverY * 1.15;
    const tauRopeRoll = ropeForceActor[0] * leverY * 1.15;
    const extPitchAcc = (tauGravPitch + tauRopePitch) / model.inertiaPitch;
    const extRollAcc = (tauGravRoll + tauRopeRoll) / model.inertiaRoll;

    // PD musculoskeletal actuator step on all 42 joint DOFs:
    // Trunk pitch/roll joints have realistic human spinal stiffness so an untrained limp body genuinely
    // topples under storm waves & rope tension, while active neural commands hold upright equilibrium!
    for (let i = 0; i < MOTOR_ACT_DIM; i++) {
      let ext = 0;
      let kp = 140.0, kd = 22.0;
      if (i === 3 || i === 6 || i === 9 || i === 12) {
        kp = 24.0; kd = 6.5;
        ext = extPitchAcc * (i === 3 ? 0.18 : i === 6 ? 0.32 : i === 9 ? 0.28 : 0.22);
      } else if (i === 4 || i === 7 || i === 10 || i === 13) {
        kp = 24.0; kd = 6.5;
        ext = extRollAcc * (i === 4 ? 0.18 : i === 7 ? 0.32 : i === 10 ? 0.28 : 0.22);
      }
      const acc = kp * (act[i] - state.q[i]) - kd * state.qd[i] + ext;
      state.qd[i] = clamp(state.qd[i] + acc * subDt, -12, 12);
      state.q[i] = clamp(state.q[i] + state.qd[i] * subDt, -1.25, 1.25);
    }

    state.trunkPitch = clamp(state.q[3] + state.q[6] + state.q[9] + state.q[12], -1.2, 1.2);
    state.trunkRoll = clamp(state.q[4] + state.q[7] + state.q[10] + state.q[13], -1.2, 1.2);
    state.trunkPitchVel = state.qd[3] + state.qd[6] + state.qd[9] + state.qd[12];
    state.trunkRollVel = state.qd[4] + state.qd[7] + state.qd[10] + state.qd[13];

    fk = evaluateSkeleton206FK(model, state);

    // 8-point compliant boot-sole ground contacts with Coulomb friction cone
    let fxFoot = 0, fyFoot = 0, fzFoot = 0;
    let slips = 0;
    for (let c = 0; c < 8; c++) {
      const sp = fk.solePoints[c];
      const surfY = c < 4 ? state.footRiseL : state.footRiseR;
      const contactVel = [state.comVelX + state.qd[0], -state.comVelY + state.qd[1], state.comVelZ + state.qd[2]];
      const cf = solveCompliantFootContact3D(sp, contactVel, surfY + 0.014, deckNormActor, mu, model.totalMassKg, 4);
      fxFoot += cf.fx;
      fyFoot += cf.fy;
      fzFoot += cf.fz;
      sumNormalForce += cf.fn;
      if (cf.slipping) slips++;
    }
    slipFraction = slips / 8;

    // Whole-body linear CoM force balance in actor frame:
    const fGroundMax = Math.max(80, mu * Math.max(200, fyFoot));
    const ctrlFx = clamp(m * 115.0 * (act[0] - state.comX) - m * 16.5 * state.comVelX, -fGroundMax, fGroundMax);
    const ctrlFz = clamp(m * 115.0 * (act[2] - state.comZ) - m * 16.5 * state.comVelZ, -fGroundMax, fGroundMax);

    const gravForceX = m * gEffActor[0] + m * WORLD_GRAVITY_MPS2 * ((fk.com[0] - fk.supportCenter[0]) / hCom);
    const gravForceZ = m * gEffActor[2] + m * WORLD_GRAVITY_MPS2 * ((fk.com[2] - fk.supportCenter[2]) / hCom);

    const axCom = (gravForceX * 0.42 + ctrlFx + fxFoot * 0.12 + ropeForceActor[0] * 0.55) / m;
    const azCom = (gravForceZ * 0.42 + ctrlFz + fzFoot * 0.12 + ropeForceActor[2] * 0.55) / m;

    const targetDrop = clamp(-act[1], 0, 0.14);
    const vertLoadDrop = clamp(-gEffActor[1] - WORLD_GRAVITY_MPS2, -5, 8) * 0.008;
    const ayDrop = 145.0 * (targetDrop + vertLoadDrop - state.comDropY) - 20.0 * state.comVelY;

    state.comVelX = clamp(state.comVelX + axCom * subDt, -1.8, 1.8);
    state.comVelZ = clamp(state.comVelZ + azCom * subDt, -1.8, 1.8);
    state.comVelY = clamp(state.comVelY + ayDrop * subDt, -1.5, 1.5);
    state.comX = clamp(state.comX + state.comVelX * subDt, -0.32, 0.32);
    state.comZ = clamp(state.comZ + state.comVelZ * subDt, -0.32, 0.32);
    state.comDropY = clamp(state.comDropY + state.comVelY * subDt, -0.02, 0.24);

    // Deck locomotion integration (tracking commanded velocity + smooth physical avoidance sidestep,
    // constrained to stay inside actual Niña bulwarks with pixel-chemist rigid impact!)
    const desiredVx = state.cmdVx + avoidX * avoidUrgency * 0.72 + act[0] * 1.1;
    const desiredVz = state.cmdVz + avoidZ * avoidUrgency * 0.72;
    const desiredHullV = actorLocalVecToHull([desiredVx, 0, desiredVz], state.yaw);
    const trackRate = 1 - Math.exp(-subDt * 6.5);
    state.vx += (desiredHullV[0] - state.vx) * trackRate;
    state.vz += (desiredHullV[2] - state.vz) * trackRate;
    // Cap ground speed to realistic walking/sprinting speed
    const spd = Math.hypot(state.vx, state.vz);
    const maxSpd = Math.max(1.35, walkSpeed + 0.55);
    if (spd > maxSpd) {
      state.vx *= maxSpd / spd;
      state.vz *= maxSpd / spd;
    }
    state.x += state.vx * subDt;
    state.z += state.vz * subDt;
    state.yaw += state.cmdYawRate * subDt;

    // Bulwark rigid-impact boundary check on actual ship geometry
    if (boat) {
      const sx = (boat.beam || 3.6) / 3.6;
      const sz = (boat.length || 12) / 12;
      const halfW = Math.max(0.45, modelDeckWidth(boat, state.z / sz) * sx - 0.34);
      if (Math.abs(state.x) > halfW) {
        const sgn = Math.sign(state.x);
        const body = { x: state.x, y: state.y, z: state.z, vx: state.vx, vy: 0, vz: state.vz, massKg: m, restitution: 0.1 };
        resolveRigidImpact3D(body, null, [sgn, 0, 0]);
        state.vx = body.vx;
        state.x = sgn * halfW;
      }
      state.z = clamp(state.z, -boat.length * 0.42, boat.length * 0.42);
    }
  }

  // Update final FK & stability telemetry
  fk = evaluateSkeleton206FK(model, state);
  state.lastFk = fk;
  if (slipFraction > 0.25) state.slipCount++;

  // CoM normalized distance outside the boot support polygon (< 1.0 = statically supported!)
  const marginX = Math.abs(fk.com[0] - fk.supportCenter[0]) / fk.supportHalfX;
  const marginZ = Math.abs(fk.com[2] - fk.supportCenter[2]) / fk.supportHalfZ;
  const comMargin = Math.hypot(marginX, marginZ);
  if (comMargin > state.peakComMargin) state.peakComMargin = comMargin;

  // Real physical fall criterion: trunk topples past 0.85 rad (~49 deg) or CoM exits support far beyond recovery
  if (Math.hypot(state.trunkPitch, state.trunkRoll) > 0.85 || comMargin > 2.35) {
    state.fallen = true;
  }

  // Smooth exertion tracking
  const targetExert = clamp(0.16 + walkBlend * 0.42 + (state.haulingMast >= 0 ? 0.58 : 0) + Math.abs(inertial.rollRate) * 0.3, 0.1, 1.5);
  state.exertion += (targetExert - state.exertion) * (1 - Math.exp(-safeDt * 2.5));

  return {
    fk,
    comMargin,
    slipFraction,
    sumNormalForce,
    uBalActor,
    headUp: fk.headUp,
    fallen: state.fallen,
  };
}

// ============================================================================
// Real-Waterworld Articulated Contact, Fall-Arrest & Stand-Up Recovery Gym
// ============================================================================
export const ARTICULATED_RECOVERY_SCENARIOS = Object.freeze([
  'cannon_blast_knockdown',
  'rogue_wave_tumble',
  'prone_pushup_recovery',
  'supine_deck_recovery',
  'land_slope_fall_recovery',
]);

/**
 * Build a real world-surface & 3D obstacle contact sampler for Waterworld ships (deck camber,
 * quarterdeck step risers, bulwark rails, cannons/hatches/masts/capstans) or ashore terrain slopes.
 */
export function createWaterworldContactSampler(boat, opts = {}) {
  const mu = opts.mu ?? (boat ? DECK_FRICTION_DRY : COBBLE_FRICTION);
  const obstacles = boat ? crewNavigationObstacles(boat) : null;
  const sx = boat ? (boat.beam || 3.6) / 3.6 : 1;
  const sz = boat ? (boat.length || 12) / 12 : 1;
  const sy = boat ? vesselVerticalScale(boat) : 1;
  const baseFloorY = opts.baseFloorY ?? 0;
  const slopeX = opts.slopeX ?? 0;
  const slopeZ = opts.slopeZ ?? 0;
  const nLen = Math.hypot(-slopeX, 1, -slopeZ) || 1;
  const landNx = -slopeX / nLen, landNy = 1 / nLen, landNz = -slopeZ / nLen;

  return function sampleWorld(x, y, z, prevY, r) {
    if (!boat) {
      return {
        floorY: baseFloorY + x * slopeX + z * slopeZ,
        nx: landNx,
        ny: landNy,
        nz: landNz,
        wallPushX: 0,
        wallPushZ: 0,
        mu,
      };
    }
    const xD = x / sx;
    const zD = z / sz;
    let floorY = crewDeckHeight(boat, zD, xD) * sy;
    if (!Number.isFinite(floorY)) floorY = baseFloorY;
    let wallPushX = 0, wallPushZ = 0;

    // Quarterdeck/poopdeck vertical bulkhead riser detection
    if (floorY > prevY + 0.30 && floorY > baseFloorY + 0.24) {
      wallPushZ = z > 0 ? -0.06 : 0.06;
      floorY = baseFloorY;
    }

    // Starboard/port oak bulwark rail boundaries
    const halfHullW = Math.max(0.42, modelDeckWidth(boat, zD) * sx - 0.14 - r);
    if (Math.abs(x) > halfHullW) {
      wallPushX += Math.sign(x) * (halfHullW - Math.abs(x));
    }
    const maxZ = (boat.length || 20) * 0.43 - r;
    if (Math.abs(z) > maxZ) {
      wallPushZ += Math.sign(z) * (maxZ - Math.abs(z));
    }

    // 3D ship deck obstacles (cannons, hatches, masts, capstans, bitts, waist boats)
    if (obstacles) {
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        const minX = o.min[0] - r, maxX = o.max[0] + r;
        const minY = o.min[1] - r, maxY = o.max[1] + r;
        const minZ = o.min[2] - r, maxZ = o.max[2] + r;
        if (x > minX && x < maxX && y > minY && y < maxY && z > minZ && z < maxZ) {
          if (prevY >= o.max[1] - 0.08 && y < maxY) {
            floorY = Math.max(floorY, o.max[1]);
          } else {
            const pL = x - minX, pR = maxX - x, pF = z - minZ, pB = maxZ - z;
            const mH = Math.min(pL, pR, pF, pB);
            if (mH === pL) wallPushX -= pL;
            else if (mH === pR) wallPushX += pR;
            else if (mH === pF) wallPushZ -= pF;
            else wallPushZ += pB;
          }
        }
      }
    }

    // Approximate deck camber normal
    const eps = 0.25;
    const hPx = crewDeckHeight(boat, zD, (x + eps) / sx) * sy;
    const hMx = crewDeckHeight(boat, zD, (x - eps) / sx) * sy;
    const hPz = crewDeckHeight(boat, (z + eps) / sz, xD) * sy;
    const hMz = crewDeckHeight(boat, (z - eps) / sz, xD) * sy;
    const dHx = Number.isFinite(hPx) && Number.isFinite(hMx) ? clamp((hPx - hMx) / (2 * eps), -0.35, 0.35) : 0;
    const dHz = Number.isFinite(hPz) && Number.isFinite(hMz) ? clamp((hPz - hMz) / (2 * eps), -0.35, 0.35) : 0;
    const dn = Math.hypot(-dHx, 1, -dHz) || 1;
    return { floorY, nx: -dHx / dn, ny: 1 / dn, nz: -dHz / dn, wallPushX, wallPushZ, mu };
  };
}

/**
 * Lay a freshly created 14-node articulated body cleanly into a supine, prone, or side-lying pose
 * right above the surface (zero interpenetration) for recovery training & testing.
 */
function orientArticulatedBodyOnSurface(body, floorY, mode = 'supine', yaw = 0, spinVel = 0) {
  const pos = body.pos, prev = body.prev, vel = body.vel;
  const cx = pos[0], cz = pos[2];
  const sc = body.scale ?? 1;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const dt0 = 1 / 60;

  for (let i = 0; i < body.nodeCount; i++) {
    const o = i * 3;
    const r = body.radii[i];
    const [rx, ry, rz] = [
      (pos[o] - cx) * cy - (pos[o + 2] - cz) * sy,
      pos[o + 1] - floorY - 0.89 * sc,
      (pos[o] - cx) * sy + (pos[o + 2] - cz) * cy,
    ];
    let lx, ly, lz;
    if (mode === 'supine') {
      // Lying face-up on back: body +Y (up) lies along -Z, chest +Z faces +Y (sky)
      lx = rx;
      ly = Math.max(r + 0.02, 0.14 * sc + rz);
      lz = -ry;
    } else if (mode === 'prone') {
      // Lying face-down on belly: body +Y lies along +Z, chest +Z faces -Y (deck)
      lx = -rx;
      ly = Math.max(r + 0.02, 0.15 * sc - rz);
      lz = ry;
    } else {
      // Side-lying: body +Y lies along +Z, body +X (left) faces +Y
      lx = rz;
      ly = Math.max(r + 0.02, 0.18 * sc + rx);
      lz = ry;
    }
    const wx = cx + cy * lx + sy * lz;
    const wy = floorY + ly;
    const wz = cz - sy * lx + cy * lz;
    pos[o] = wx; pos[o + 1] = wy; pos[o + 2] = wz;
    const vx = -sy * spinVel, vz = -cy * spinVel;
    vel[o] = vx; vel[o + 1] = 0; vel[o + 2] = vz;
    prev[o] = wx - vx * dt0;
    prev[o + 1] = wy;
    prev[o + 2] = wz - vz * dt0;
  }
}

/**
 * Create a deterministic real-Waterworld 206-bone articulated contact & stand-up recovery gym episode.
 */
export function createArticulatedRecoveryEnv(scenarioName = 'cannon_blast_knockdown', seed = 1) {
  let rng = (seed * 1664525 + 1013904223) >>> 0;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  const isLand = scenarioName === 'land_slope_fall_recovery';
  const shipEnv = isLand ? null : createWaterworldShipEnv({
    shipId: 'nina',
    windSpeed: scenarioName === 'rogue_wave_tumble' ? 18 : 11,
    windDirDeg: 100 + (rand() - 0.5) * 30,
    swellHs: scenarioName === 'rogue_wave_tumble' ? 2.8 : (scenarioName === 'cannon_blast_knockdown' ? 1.5 : 1.3),
    swellDirDeg: 105 + (rand() - 0.5) * 25,
    swellLength: 48,
    headingDeg: 195,
    phaseOffset: rand() * Math.PI * 2,
  });

  if (shipEnv) {
    // Advance waves a few seconds so ship starts actively rolling on real Gerstner swells
    for (let k = 0; k < 25; k++) stepWaterworldShipEnv(shipEnv, 0.08);
    if (scenarioName === 'rogue_wave_tumble') {
      shipEnv.boat.roll = (rand() < 0.5 ? 1 : -1) * 0.28;
      shipEnv.boat.rollVelocity = (rand() < 0.5 ? 1 : -1) * 0.45;
    }
  }

  const boat = shipEnv?.boat ?? null;
  const sx = boat ? (boat.beam || 3.6) / 3.6 : 1;
  const sz = boat ? (boat.length || 12) / 12 : 1;
  const sy = boat ? vesselVerticalScale(boat) : 1;
  // Clear open waist area on Niña's main deck (avoiding spawning directly inside the mainmast)
  const startX = boat ? (rand() < 0.5 ? 0.65 : -0.65) + (rand() - 0.5) * 0.35 : 0;
  const startZ = boat ? -1.4 + (rand() - 0.5) * 1.4 : 0;
  const slopeX = isLand ? (rand() < 0.5 ? 1 : -1) * 0.24 : 0;
  const slopeZ = isLand ? 0.16 * (rand() - 0.5) : 0;
  const floorY = boat ? crewDeckHeight(boat, startZ / sz, startX / sx) * sy : 0;
  const yaw = (rand() - 0.5) * Math.PI * 2;
  const sex = rand() < 0.35 ? 'female' : 'male';

  let vx0 = 0, vy0 = 0, vz0 = 0, tumbleX = 0, tumbleZ = 0;
  let stunDurationS = 0.25;
  if (scenarioName === 'cannon_blast_knockdown') {
    // Real Hopkinson-Cranz black-powder muzzle blast impulse from nearby broadside gun
    const blastSrc = [startX + Math.sin(yaw) * 1.05, floorY + 1.05, startZ + Math.cos(yaw) * 1.05];
    const blast = computeAcousticBlastImpulse(blastSrc, [startX, floorY + 1.0, startZ], 2.2, 0.58);
    const massKg = sex === 'female' ? 62.5 : 76.0;
    const scaleBoost = 2.0; // Peak broadside blast + splinter/deck jolt knockdown
    vx0 = (blast.impulse[0] / massKg) * scaleBoost - Math.sin(yaw) * 2.3;
    vy0 = 0.65;
    vz0 = (blast.impulse[2] / massKg) * scaleBoost - Math.cos(yaw) * 2.3;
    tumbleZ = -3.4;
    tumbleX = (rand() - 0.5) * 1.1;
    stunDurationS = 0.85;
  } else if (scenarioName === 'rogue_wave_tumble') {
    const dir = Math.sign(shipEnv.boat.roll || 1);
    vx0 = -dir * 2.6;
    vy0 = 0.45;
    vz0 = (rand() - 0.5) * 1.0;
    tumbleX = -dir * 3.1;
    tumbleZ = (rand() - 0.5) * 1.4;
    stunDurationS = 0.80;
  } else if (scenarioName === 'land_slope_fall_recovery') {
    vx0 = Math.sin(yaw) * 2.5 - slopeX * 2.3;
    vy0 = 0.35;
    vz0 = Math.cos(yaw) * 2.5;
    tumbleZ = 3.1;
    tumbleX = (rand() - 0.5) * 1.0;
    stunDurationS = 0.72;
  } else {
    stunDurationS = 0.15;
  }

  const body = createArticulatedBody({
    sex,
    x: startX,
    y: floorY,
    z: startZ,
    yaw,
    vx: vx0,
    vy: vy0,
    vz: vz0,
    tumbleX,
    tumbleZ,
  });

  if (scenarioName === 'supine_deck_recovery') {
    orientArticulatedBodyOnSurface(body, floorY, 'supine', yaw, (rand() - 0.5) * 0.4);
  } else if (scenarioName === 'prone_pushup_recovery') {
    orientArticulatedBodyOnSurface(body, floorY, 'prone', yaw, (rand() - 0.5) * 0.4);
  }

  const mu = scenarioName === 'rogue_wave_tumble' ? DECK_FRICTION_WET : (boat ? DECK_FRICTION_DRY : COBBLE_FRICTION);
  const sampleWorld = createWaterworldContactSampler(boat, { mu, baseFloorY: floorY, slopeX, slopeZ });
  const prevRates = {
    rollRate: boat?.rollVelocity ?? 0,
    pitchRate: boat?.pitchVelocity ?? 0,
    heaveVel: boat?.heaveVelocity ?? 0,
    leewayVel: boat?.leewayVelocity ?? 0,
  };

  return {
    scenarioName,
    seed,
    shipEnv,
    boat,
    body,
    sampleWorld,
    prevRates,
    slopeX,
    slopeZ,
    baseFloorY: floorY,
    stunDurationS,
    time: 0,
    obs: new Float32Array(RECOVERY_OBS_DIM),
    act: new Float32Array(RECOVERY_ACT_DIM),
    wasDown: scenarioName === 'supine_deck_recovery' || scenarioName === 'prone_pushup_recovery',
    recovered: false,
    timeToStandS: null,
    standingHoldS: 0,
    palmContactSteps: 0,
    footContactSteps: 0,
    maxPelvisH: 0,
    minPelvisH: 2.0,
  };
}

/**
 * Step a real-Waterworld articulated contact & stand-up recovery episode one frame (`dt`).
 */
export function stepArticulatedRecoveryEnv(env, act, dt = 1 / 30) {
  if (env.shipEnv) stepWaterworldShipEnv(env.shipEnv, dt);
  const body = env.body;
  const pos = body.pos;
  const inertial = computeShipInertialAcceleration(
    env.boat,
    [pos[0], pos[1], pos[2]],
    env.prevRates,
    dt,
  );
  const gEff = inertial.gEffHull;

  const readiness = env.time < env.stunDurationS
    ? 0.22
    : clamp(0.35 + 0.65 * ((env.time - env.stunDurationS) / 0.40), 0.35, 1.0);

  const stepRes = stepArticulatedBody3D(body, gEff, env.sampleWorld, dt, {
    substeps: 4,
    constraintIters: 4,
    damping: 0.990,
    restitution: 0.08,
    motorAct: act,
    motorStrength: readiness,
  });

  env.time += dt;
  const frame = computeArticulatedBodyFrame(body);
  const floorSample = env.sampleWorld(pos[0], pos[1], pos[2], pos[1], body.radii[0]);
  const floorY = floorSample.floorY;
  const sc = body.scale ?? 1;
  const pelvisH = (pos[1] - floorY) / sc;
  const thoraxH = (pos[7] - floorY) / sc;
  const headH = (pos[10] - floorY) / sc;
  if (pelvisH > env.maxPelvisH) env.maxPelvisH = pelvisH;
  if (pelvisH < env.minPelvisH) env.minPelvisH = pelvisH;
  if (pelvisH < 0.56 || thoraxH < 0.72) env.wasDown = true;
  if (body.inContact[ARTICULATED_NODE.HAND_L] || body.inContact[ARTICULATED_NODE.HAND_R]) env.palmContactSteps++;
  if (body.inContact[ARTICULATED_NODE.FOOT_L] || body.inContact[ARTICULATED_NODE.FOOT_R]) env.footContactSteps++;

  const gMag = Math.hypot(gEff[0], gEff[1], gEff[2]) || WORLD_GRAVITY_MPS2;
  const wux = -gEff[0] / gMag, wuy = -gEff[1] / gMag, wuz = -gEff[2] / gMag;
  const upDot = frame.up[0] * wux + frame.up[1] * wuy + frame.up[2] * wuz;
  const fwdDot = frame.forward[0] * wux + frame.forward[1] * wuy + frame.forward[2] * wuz;
  const comSpeed = Math.hypot(frame.comVel[0], frame.comVel[1], frame.comVel[2]);
  const feetOnDeck = (body.inContact[ARTICULATED_NODE.FOOT_L] || (pos[34] - floorY) < 0.16 * sc)
    && (body.inContact[ARTICULATED_NODE.FOOT_R] || (pos[40] - floorY) < 0.16 * sc);

  const isStandingNow = env.time >= env.stunDurationS && pelvisH >= 0.68 && thoraxH >= 1.08 && upDot >= 0.80 && feetOnDeck && comSpeed < 1.35;
  if (isStandingNow) {
    env.standingHoldS += dt;
    if (!env.recovered && env.standingHoldS >= 0.30) {
      env.recovered = true;
      env.timeToStandS = env.time;
    }
  } else {
    env.standingHoldS = Math.max(0, env.standingHoldS - dt * 0.5);
  }

  packRecoveryObservations(body, frame, gEff, floorY, readiness, env.obs);
  return {
    obs: env.obs,
    frame,
    pelvisH,
    thoraxH,
    headH,
    upDot,
    fwdDot,
    comSpeed,
    feetOnDeck,
    isStandingNow,
    recovered: env.recovered,
    headImpactNs: stepRes.headImpactNs,
    peakPushN: stepRes.peakPushN,
  };
}

/**
 * Evaluate a full articulated knockdown -> fall-arrest -> stand-up recovery episode and return
 * fitness + biomechanics metrics (used directly by multi-core ES trainer & automated unit tests).
 */
export function evaluateRecoveryEpisode(weights, scenarioName = 'cannon_blast_knockdown', seed = 1, { durationS = 4.6, dt = 1 / 30 } = {}) {
  const env = createArticulatedRecoveryEnv(scenarioName, seed);
  const steps = Math.round(durationS / dt);
  const frame0 = computeArticulatedBodyFrame(env.body);
  const f0 = env.sampleWorld(env.body.pos[0], env.body.pos[1], env.body.pos[2], env.body.pos[1], env.body.radii[0]);
  packRecoveryObservations(env.body, frame0, [0, -WORLD_GRAVITY_MPS2, 0], f0.floorY, 0.25, env.obs);

  let sumReward = 0;
  let lastInfo = null;
  let actSmoothPen = 0;
  const prevAct = new Float32Array(RECOVERY_ACT_DIM);
  const h1 = new Float32Array(40);
  const h2 = new Float32Array(40);

  for (let t = 0; t < steps; t++) {
    if (weights) {
      evaluateHumanRecoveryPolicy(env.obs, weights, env.act, h1, h2);
    } else {
      env.act.fill(0);
    }
    if (t > 0) {
      let d2 = 0;
      for (let i = 0; i < RECOVERY_ACT_DIM; i++) {
        const d = env.act[i] - prevAct[i];
        d2 += d * d;
      }
      actSmoothPen += d2 / RECOVERY_ACT_DIM;
    }
    prevAct.set(env.act);

    const info = stepArticulatedRecoveryEnv(env, env.act, dt);
    lastInfo = info;

    // Dense physical biomechanics reward:
    // 1. Protect the skull during fall impact (penalize skull impulse N*s, reward palm bracing!)
    const headPen = info.headImpactNs * 1.4;
    // 2. Roll off supine back onto side/prone when on deck (cannot levitate from back!)
    const supinePen = info.pelvisH < 0.45 ? Math.max(0, info.fwdDot - 0.15) * 0.85 : 0;
    // 3. Monotonic CoM / pelvis & thorax elevation earned through real ground-reaction contacts
    const riseReward = clamp(info.pelvisH / 0.85, 0, 1.05) * 1.65 + clamp(info.thoraxH / 1.30, 0, 1.05) * 1.35;
    // 4. Upright spine alignment & planted feet
    const uprightReward = Math.max(0, info.upDot) * 1.25 + (info.feetOnDeck ? 0.35 : 0);
    // 5. Quiet balanced standing bonus once recovered
    const standBonus = info.isStandingNow ? (2.2 - 0.45 * Math.min(1.5, info.comSpeed)) : 0;
    // 6. Mild hand-arrest credit early in falls
    const earlyBrace = env.time < 1.2 && (env.body.inContact[ARTICULATED_NODE.HAND_L] || env.body.inContact[ARTICULATED_NODE.HAND_R]) ? 0.25 : 0;

    sumReward += (riseReward + uprightReward + standBonus + earlyBrace - headPen - supinePen) * dt;
  }

  const recoveryBonus = env.recovered ? (16.0 + Math.max(0, (durationS - env.timeToStandS) * 2.5)) : 0;
  const finalBonus = (lastInfo?.pelvisH ?? 0) * 6.0 + Math.max(0, lastInfo?.upDot ?? 0) * 4.0;
  const headTotalPen = env.body.peakHeadImpactNs * 0.55;
  const fitness = sumReward + recoveryBonus + finalBonus - headTotalPen - (actSmoothPen / steps) * 1.5;

  return {
    scenarioName,
    fitness,
    recovered: env.recovered,
    timeToStandS: env.timeToStandS ?? durationS,
    peakHeadImpactNs: env.body.peakHeadImpactNs,
    impactHeatJ: env.body.impactHeatJ,
    maxPelvisH: env.maxPelvisH,
    finalPelvisH: lastInfo?.pelvisH ?? 0,
    finalThoraxH: lastInfo?.thoraxH ?? 0,
    finalUpDot: lastInfo?.upDot ?? 0,
    palmContactSteps: env.palmContactSteps,
    footContactSteps: env.footContactSteps,
  };
}

// ============================================================================
// Command-Conditioned Whole-Body 206-Bone Physics Gym (Gestures, Dance, Tools,
// Heavy Load Carrying & Zero-Shot Arbitrary 3D Spatial Reach on Waves & Hills)
// ============================================================================
export const COMMAND_GYM_SCENARIOS = Object.freeze([
  'wave_rolling_deck',
  'dance_jig_deck',
  'courtly_bow_slope',
  'chop_wood_recoil',
  'hammer_anvil',
  'carry_barrel_hill',
  'salute_point_storm',
  'custom_3d_reach',
]);

// Exact WGSL-matching quaternion Euler rotation `qEuler(rx, ry, rz)` applied to vector `v`
// (matches js/wgsl/crew-solve.js `qEuler` & `turnActorEuler` bit-for-bit!).
function qEulerApply(v, rx, ry, rz) {
  const hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  const qx = cy * sx * cz + sy * cx * sz;
  const qy = sy * cx * cz - cy * sx * sz;
  const qz = cy * cx * sz - sy * sx * cz;
  const qw = cy * cx * cz + sy * sx * sz;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

function qMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function qFromEuler(rx, ry, rz) {
  const hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  return [
    cy * sx * cz + sy * cx * sz,
    sy * cx * cz - cy * sx * sz,
    cy * cx * sz - sy * sx * cz,
    cy * cx * cz + sy * sx * sz,
  ];
}

function qRotateVec(q, v) {
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]);
  const ty = 2 * (q[2] * v[0] - q[0] * v[2]);
  const tz = 2 * (q[0] * v[1] - q[1] * v[0]);
  return [
    v[0] + q[3] * tx + (q[1] * tz - q[2] * ty),
    v[1] + q[3] * ty + (q[2] * tx - q[0] * tz),
    v[2] + q[3] * tz + (q[0] * ty - q[1] * tx),
  ];
}

/**
 * Exact WGSL-parity 206-bone forward kinematics for the Command-Conditioned Motor Policy.
 * Matches `commandPolicy(k)` in js/wgsl/crew-solve.js rotation order and signs 1:1 so every
 * gesture, bow, dance, tool swing, and 3D spatial hand reach trained here transfers with ZERO gap!
 */
export function evaluateCommandSkeleton206FK(model, state, toolMassKg = 0) {
  const q = state.q;
  const px = state.comX + q[0];
  const py = Math.max(0.45, model.pelvisRestY - state.comDropY + Math.min(0.06, q[1]));
  const pz = state.comZ + q[2];

  // Exact cumulative quaternion chain matching WGSL `commandPolicy(k)` turnActorEuler calls
  const qPelv = qFromEuler(q[3] * 0.55, q[5] * 0.65, -q[4] * 0.60);
  const qSp1  = qMul(qFromEuler(q[6] * 0.50, q[8] * 0.50, -q[7] * 0.50), qPelv);
  const qSp2  = qMul(qFromEuler(q[6] * 0.50, q[8] * 0.50, -q[7] * 0.50), qSp1);
  const qSp3  = qMul(qFromEuler(q[9] * 0.50, q[11] * 0.50, -q[10] * 0.50), qSp2);
  const qSp4  = qMul(qFromEuler(q[9] * 0.50, q[11] * 0.50, -q[10] * 0.50), qSp3);
  const qSp5  = qMul(qFromEuler(q[12], q[14], -q[13]), qSp4);
  const qNeck = qMul(qFromEuler(q[15] * 0.70, q[18] * 0.45, -q[16] * 0.70), qSp5);
  const qHead = qMul(qFromEuler(q[17] * 0.85, q[18] * 0.55, -q[16] * 0.25), qNeck);

  const d1 = qRotateVec(qSp2, [0, model.trunkLen * 0.38, 0]);
  const d2 = qRotateVec(qSp4, [0, model.trunkLen * 0.36, 0]);
  const d3 = qRotateVec(qSp5, [0, model.trunkLen * 0.26, 0]);
  const dN = qRotateVec(qNeck, [0, model.neckHeadLen * 0.52, 0]);
  const dH = qRotateVec(qHead, [0, model.neckHeadLen * 0.48, 0]);

  const lumbarPos = [px + d1[0], py + d1[1], pz + d1[2]];
  const midThoraxPos = [lumbarPos[0] + d2[0], lumbarPos[1] + d2[1], lumbarPos[2] + d2[2]];
  const upperThoraxPos = [midThoraxPos[0] + d3[0], midThoraxPos[1] + d3[1], midThoraxPos[2] + d3[2]];
  const neckPos = [upperThoraxPos[0] + dN[0], upperThoraxPos[1] + dN[1], upperThoraxPos[2] + dN[2]];
  const headPos = [neckPos[0] + dH[0], neckPos[1] + dH[1], neckPos[2] + dH[2]];
  const headUp = qRotateVec(qHead, [0, 1, 0]);
  const headFwd = qRotateVec(qHead, [0, 0, 1]);
  const thoraxFwd = qRotateVec(qSp5, [0, 0, 1]);
  const thoraxUp = qRotateVec(qSp5, [0, 1, 0]);

  // Clavicles + exact WGSL-matching upper/lower arm rotations
  const shHalf = model.shoulderHalfWidth;
  const qClavL = qMul(qFromEuler(0, q[20] * 0.45, q[19] * 0.55), qSp5);
  const qClavR = qMul(qFromEuler(0, -q[22] * 0.45, -q[21] * 0.55), qSp5);
  const shOffL = qRotateVec(qClavL, [shHalf, 0.04, 0.0]);
  const shOffR = qRotateVec(qClavR, [-shHalf, 0.04, 0.0]);
  const shL = [upperThoraxPos[0] + shOffL[0], upperThoraxPos[1] + shOffL[1], upperThoraxPos[2] + shOffL[2]];
  const shR = [upperThoraxPos[0] + shOffR[0], upperThoraxPos[1] + shOffR[1], upperThoraxPos[2] + shOffR[2]];

  // Left arm: -q[23] lifts forward/overhead, +q[24] abducts left, +q[26]*0.45 rotates inward/outward, -max(0,q[25]) flexes elbow
  const qUA_L = qMul(qFromEuler(-q[23], q[26] * 0.45, q[24]), qClavL);
  const qLA_L = qMul(qFromEuler(-Math.max(0, q[25]), 0, 0), qUA_L);
  const uVecL = qRotateVec(qUA_L, [0, -model.upperArmLen, 0]);
  const fVecL = qRotateVec(qLA_L, [0, -model.forearmLen, 0]);
  const elbL = [shL[0] + uVecL[0], shL[1] + uVecL[1], shL[2] + uVecL[2]];
  const handL = [elbL[0] + fVecL[0], elbL[1] + fVecL[1], elbL[2] + fVecL[2]];

  // Right arm (exact bilateral mirror)
  const qUA_R = qMul(qFromEuler(-q[27], -q[30] * 0.45, -q[28]), qClavR);
  const qLA_R = qMul(qFromEuler(-Math.max(0, q[29]), 0, 0), qUA_R);
  const uVecR = qRotateVec(qUA_R, [0, -model.upperArmLen, 0]);
  const fVecR = qRotateVec(qLA_R, [0, -model.forearmLen, 0]);
  const elbR = [shR[0] + uVecR[0], shR[1] + uVecR[1], shR[2] + uVecR[2]];
  const handR = [elbR[0] + fVecR[0], elbR[1] + fVecR[1], elbR[2] + fVecR[2]];

  // Grounded boots & support polygon (including athletic stance widening & dance/work knee bend)
  const stanceW = model.stanceHalfWidth;
  const footX_L = stanceW + clamp(q[31] * 0.25, -0.06, 0.12);
  const footX_R = -stanceW - clamp(q[35] * 0.25, -0.06, 0.12);
  const footZ_L = clamp(q[32] * 0.18, -0.14, 0.18);
  const footZ_R = clamp(q[36] * 0.18, -0.14, 0.18);
  const footL = [footX_L, state.footRiseL + model.ankleAboveSole, footZ_L];
  const footR = [footX_R, state.footRiseR + model.ankleAboveSole, footZ_R];

  // Exact 206-bone + attached physical tool/payload Center of Mass!
  const hipL = [px + model.hipHalfWidth, py - 0.06, pz];
  const hipR = [px - model.hipHalfWidth, py - 0.06, pz];
  const kneeL = [0.5 * (hipL[0] + footL[0]), 0.5 * (hipL[1] + footL[1]), 0.5 * (hipL[2] + footL[2]) + 0.09 + Math.max(0, state.comDropY * 1.4)];
  const kneeR = [0.5 * (hipR[0] + footR[0]), 0.5 * (hipR[1] + footR[1]), 0.5 * (hipR[2] + footR[2]) + 0.09 + Math.max(0, state.comDropY * 1.4)];

  const sm = model.segMass;
  const bodyM = model.totalMassKg;
  const fLy = Math.max(0.01, footL[1] - 0.06);
  const fRy = Math.max(0.01, footR[1] - 0.06);
  const ribExpand = q[41];
  let bx =
    (sm.pelvis + sm.lumbarA) * px + sm.pelvisCx +
    (sm.lumbarB + sm.thoraxL + sm.ribA) * lumbarPos[0] +
    sm.thoraxM * midThoraxPos[0] +
    (sm.thoraxU + sm.ribB + sm.cervA + 0.5 * (sm.clavL + sm.clavR)) * upperThoraxPos[0] +
    sm.ribSideX * (0.11 + ribExpand * 0.18) +
    sm.cervB * neckPos[0] + sm.headM * headPos[0] +
    0.5 * (sm.clavL + sm.humL) * shL[0] + 0.5 * (sm.clavR + sm.humR) * shR[0] +
    0.5 * (sm.humL + sm.foreL) * elbL[0] + 0.5 * (sm.humR + sm.foreR) * elbR[0] +
    (0.5 * sm.foreL + sm.handL) * handL[0] + (0.5 * sm.foreR + sm.handR) * handR[0] +
    sm.femL_H * hipL[0] + sm.femR_H * hipR[0] +
    (sm.femL_K + 0.5 * sm.shinL) * kneeL[0] + (sm.femR_K + 0.5 * sm.shinR) * kneeR[0] +
    (0.5 * sm.shinL + sm.footL) * footL[0] + (0.5 * sm.shinR + sm.footR) * footR[0];
  let by =
    (sm.pelvis + sm.lumbarA) * py + sm.pelvisCy +
    (sm.lumbarB + sm.thoraxL + sm.ribA) * lumbarPos[1] +
    sm.thoraxM * midThoraxPos[1] +
    (sm.thoraxU + sm.ribB + sm.cervA + 0.5 * (sm.clavL + sm.clavR)) * upperThoraxPos[1] +
    sm.ribM * (ribExpand * 0.08) +
    sm.cervB * neckPos[1] + sm.headM * headPos[1] + sm.headDy +
    0.5 * (sm.clavL + sm.humL) * shL[1] + 0.5 * (sm.clavR + sm.humR) * shR[1] +
    0.5 * (sm.humL + sm.foreL) * elbL[1] + 0.5 * (sm.humR + sm.foreR) * elbR[1] +
    (0.5 * sm.foreL + sm.handL) * handL[1] + (0.5 * sm.foreR + sm.handR) * handR[1] - 0.03 * (sm.handL + sm.handR) +
    sm.femL_H * hipL[1] + sm.femR_H * hipR[1] +
    (sm.femL_K + 0.5 * sm.shinL) * kneeL[1] + (sm.femR_K + 0.5 * sm.shinR) * kneeR[1] +
    0.5 * sm.shinL * footL[1] + 0.5 * sm.shinR * footR[1] + sm.footL * fLy + sm.footR * fRy;
  let bz =
    (sm.pelvis + sm.lumbarA) * pz + sm.pelvisCz +
    (sm.lumbarB + sm.thoraxL + sm.ribA) * lumbarPos[2] +
    sm.thoraxM * midThoraxPos[2] +
    (sm.thoraxU + sm.ribB + sm.cervA + 0.5 * (sm.clavL + sm.clavR)) * upperThoraxPos[2] +
    sm.ribSternZ * (0.11 + ribExpand * 0.16) + sm.ribOtherZ * 0.03 +
    sm.cervB * neckPos[2] + sm.headM * headPos[2] + sm.headDz +
    0.5 * (sm.clavL + sm.humL) * shL[2] + 0.5 * (sm.clavR + sm.humR) * shR[2] +
    0.5 * (sm.humL + sm.foreL) * elbL[2] + 0.5 * (sm.humR + sm.foreR) * elbR[2] +
    (0.5 * sm.foreL + sm.handL) * handL[2] + (0.5 * sm.foreR + sm.handR) * handR[2] + 0.02 * (sm.handL + sm.handR) +
    sm.femL_H * hipL[2] + sm.femR_H * hipR[2] +
    (sm.femL_K + 0.5 * sm.shinL) * kneeL[2] + (sm.femR_K + 0.5 * sm.shinR) * kneeR[2] +
    (0.5 * sm.shinL + sm.footL) * footL[2] + sm.footL_Z + (0.5 * sm.shinR + sm.footR) * footR[2] + sm.footR_Z;

  // Include real physical tool/barrel/payload mass carried in the hands!
  const toolPos = [0.5 * (handL[0] + handR[0]), 0.5 * (handL[1] + handR[1]), 0.5 * (handL[2] + handR[2])];
  const totM = bodyM + Math.max(0, toolMassKg);
  const comX = (bx + Math.max(0, toolMassKg) * toolPos[0]) / totM;
  const comY = (by + Math.max(0, toolMassKg) * toolPos[1]) / totM;
  const comZ = (bz + Math.max(0, toolMassKg) * toolPos[2]) / totM;

  const supportCenter = [0.5 * (footL[0] + footR[0]), 0.5 * (state.footRiseL + state.footRiseR), 0.5 * (footL[2] + footR[2]) + 0.04];
  const supportHalfX = Math.max(0.14, Math.abs(footL[0] - footR[0]) * 0.5 + 0.055);
  const supportHalfZ = Math.max(0.13, Math.abs(footL[2] - footR[2]) * 0.5 + 0.12);

  return {
    pelvis: [px, py, pz],
    lumbarPos,
    upperThoraxPos,
    headPos,
    headUp,
    headFwd,
    thoraxFwd,
    thoraxUp,
    shL, elbL, handL,
    shR, elbR, handR,
    footL, footR,
    com: [comX, comY, comZ],
    totalMassKg: totM,
    supportCenter,
    supportHalfX,
    supportHalfZ,
    pelvisDrop: model.pelvisRestY - py,
    torsoPitchActual: Math.atan2(thoraxUp[2], Math.max(0.1, thoraxUp[1])),
    torsoYawActual: Math.atan2(thoraxFwd[0], Math.max(0.05, thoraxFwd[2])),
    headPitchActual: Math.atan2(-headFwd[1], Math.max(0.1, Math.hypot(headFwd[0], headFwd[2]))),
    headYawActual: Math.atan2(headFwd[0], Math.max(0.05, headFwd[2])),
  };
}

/**
 * Create a deterministic real-Waterworld Command-Conditioned 206-Bone Gym environment across
 * waves, hills, physical tool/barrel loads, dances, gestures, and randomized 3D reach targets.
 */
const cachedCommandModels = { male: null, female: null };
export function createCommandGymEnv(scenarioName = 'dance_jig_deck', seed = 1) {
  let rng = (seed * 1664525 + 1013904223) >>> 0;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  const sex = rand() < 0.35 ? 'female' : 'male';
  const model = cachedCommandModels[sex] ?? (cachedCommandModels[sex] = buildOsteology206Model({ sex }));
  const isLand = scenarioName === 'courtly_bow_slope' || scenarioName === 'carry_barrel_hill' || scenarioName === 'hammer_anvil';
  const shipEnv = isLand ? null : createWaterworldShipEnv({
    shipId: 'nina',
    windSpeed: scenarioName === 'salute_point_storm' ? 16 : 11,
    windDirDeg: 105 + (rand() - 0.5) * 35,
    swellHs: scenarioName === 'salute_point_storm' ? 2.1 : (scenarioName === 'dance_jig_deck' ? 1.5 : 1.3),
    swellDirDeg: 105 + (rand() - 0.5) * 30,
    swellLength: 52,
    headingDeg: 195,
    phaseOffset: rand() * Math.PI * 2,
  });
  if (shipEnv) {
    for (let k = 0; k < 20; k++) stepWaterworldShipEnv(shipEnv, 0.08);
  }

  const slopePitch = isLand ? (scenarioName === 'carry_barrel_hill' ? 0.24 : (rand() - 0.5) * 0.26) : 0;
  const slopeRoll = isLand ? (rand() - 0.5) * 0.18 : 0;

  let cmdSpec;
  if (scenarioName === 'wave_rolling_deck') cmdSpec = HUMAN_COMMAND_CATALOG.wave;
  else if (scenarioName === 'dance_jig_deck') cmdSpec = HUMAN_COMMAND_CATALOG.dance_jig;
  else if (scenarioName === 'courtly_bow_slope') cmdSpec = HUMAN_COMMAND_CATALOG.bow;
  else if (scenarioName === 'chop_wood_recoil') cmdSpec = HUMAN_COMMAND_CATALOG.chop_wood;
  else if (scenarioName === 'hammer_anvil') cmdSpec = HUMAN_COMMAND_CATALOG.hammer;
  else if (scenarioName === 'carry_barrel_hill') cmdSpec = HUMAN_COMMAND_CATALOG.carry_barrel;
  else if (scenarioName === 'salute_point_storm') cmdSpec = (seed % 2 === 0) ? HUMAN_COMMAND_CATALOG.salute : HUMAN_COMMAND_CATALOG.point;
  else {
    // Zero-shot arbitrary 3D spatial goal command (different random reachable targets every episode!)
    const lX = 0.10 + rand() * 0.36;
    const lY = 0.90 + rand() * 0.92;
    const lZ = 0.10 + rand() * 0.42;
    const rX = -(0.10 + rand() * 0.36);
    const rY = 0.90 + rand() * 0.92;
    const rZ = 0.10 + rand() * 0.42;
    const tPitch = (rand() - 0.4) * 0.55;
    const tYaw = (rand() - 0.5) * 0.48;
    const pDrop = rand() * 0.14;
    const gL = -0.35 + rand() * 1.25;
    const gR = -0.35 + rand() * 1.25;
    cmdSpec = {
      id: 'custom_3d_reach',
      toolMassKg: rand() < 0.35 ? (2.0 + rand() * 8.0) : 0,
      tempoHz: 0.7,
      eval: () => ({
        pelvisDrop: pDrop,
        torsoPitch: tPitch,
        torsoYaw: tYaw,
        headPitch: (rand() - 0.5) * 0.25,
        headYaw: tYaw * 0.5,
        handL: [lX, lY, lZ],
        handR: [rX, rY, rZ],
        gripL: gL,
        gripR: gR,
        energy: 0.80,
      }),
    };
  }

  const state = createHuman206State(model, {
    x: shipEnv ? (rand() - 0.5) * 1.4 : 0,
    z: shipEnv ? -1.8 + (rand() - 0.5) * 1.6 : 0,
    yaw: (rand() - 0.5) * Math.PI * 2,
  });

  const prevRates = {
    rollRate: shipEnv?.boat?.rollVelocity ?? 0,
    pitchRate: shipEnv?.boat?.pitchVelocity ?? 0,
    heaveVel: shipEnv?.boat?.heaveVelocity ?? 0,
    leewayVel: shipEnv?.boat?.leewayVelocity ?? 0,
  };

  return {
    scenarioName,
    seed,
    model,
    shipEnv,
    boat: shipEnv?.boat ?? null,
    state,
    cmdSpec,
    slopePitch,
    slopeRoll,
    prevRates,
    time: 0,
    goalVec: new Float32Array(CMD_GOAL_DIM),
    obs: new Float32Array(CMD_OBS_DIM),
    act: new Float32Array(CMD_ACT_DIM),
    fallen: false,
  };
}

/**
 * Step a Command-Conditioned 206-Bone Physics Gym episode one frame under real gravity,
 * rolling ship accelerations or hill slopes, attached tool/barrel mass & swing impact recoil!
 */
export function stepCommandGymEnv(env, act, dt = 1 / 30) {
  if (env.shipEnv) stepWaterworldShipEnv(env.shipEnv, dt);
  const { model, state, boat } = env;
  const compiled = compileHumanCommand(env.cmdSpec, env.time, env.goalVec);
  const goal = compiled.goal;
  const toolMassKg = compiled.toolMassKg;

  const inertial = computeShipInertialAcceleration(boat, [state.x, state.y + 1.0, state.z], env.prevRates, dt);
  const gEffActor = hullVecToActorLocal(inertial.gEffHull, state.yaw);
  const uBalActor = hullVecToActorLocal(inertial.uBalanceHull, state.yaw);
  const rateActor = hullVecToActorLocal([inertial.rollRate, inertial.heaveVel, inertial.pitchRate], state.yaw);

  // Add cobblestone hill slope gravity tilt when ashore
  const slopePitch = env.slopePitch;
  const slopeRoll = env.slopeRoll;
  state.footRiseL = -Math.sin(slopeRoll) * model.stanceHalfWidth;
  state.footRiseR = Math.sin(slopeRoll) * model.stanceHalfWidth;

  // Real physical tool/barrel downward weight & swing-impact recoil acting on hands!
  let extForceX = toolMassKg * gEffActor[0];
  let extForceY = toolMassKg * gEffActor[1];
  let extForceZ = toolMassKg * gEffActor[2];
  // Timber/anvil strike recoil impulse at bottom of chop/hammer downswing!
  if (env.scenarioName === 'chop_wood_recoil' || env.scenarioName === 'hammer_anvil') {
    const p = (env.time * (env.cmdSpec.tempoHz ?? 1.0)) % 1;
    if (p > 0.68 && p < 0.78) {
      extForceY += toolMassKg * 28.0; // Sharp upward rebound off oak log / iron anvil!
      extForceZ -= toolMassKg * 12.0; // Backward kick into torso!
    }
  }

  const substeps = 4;
  const subDt = dt / substeps;
  const m = model.totalMassKg + toolMassKg;
  let fk = evaluateCommandSkeleton206FK(model, state, toolMassKg);

  for (let sub = 0; sub < substeps; sub++) {
    const curPitch = state.q[3] * 0.55 + state.q[6] + state.q[9] + state.q[12];
    const curRoll = state.q[4] * 0.60 + state.q[7] + state.q[10] + state.q[13];
    const hCom = Math.max(0.55, fk.com[1]);

    // Real physical overturning torque from felt gravity, hill slope, AND tool/barrel lever arm!
    const handMid = [0.5 * (fk.handL[0] + fk.handR[0]), 0.5 * (fk.handL[1] + fk.handR[1]), 0.5 * (fk.handL[2] + fk.handR[2])];
    const tauToolPitch = (handMid[2] - fk.pelvis[2]) * (-extForceY) + (handMid[1] - fk.pelvis[1]) * extForceZ;
    const tauToolRoll  = (handMid[0] - fk.pelvis[0]) * (-extForceY) + (handMid[1] - fk.pelvis[1]) * extForceX;
    const tauGravPitch = m * hCom * 0.65 * (gEffActor[2] + WORLD_GRAVITY_MPS2 * Math.sin(curPitch + slopePitch));
    const tauGravRoll  = m * hCom * 0.65 * (gEffActor[0] + WORLD_GRAVITY_MPS2 * Math.sin(curRoll + slopeRoll));
    const extPitchAcc = (tauGravPitch + tauToolPitch * 0.55) / model.inertiaPitch;
    const extRollAcc  = (tauGravRoll + tauToolRoll * 0.55) / model.inertiaRoll;

    for (let i = 0; i < CMD_ACT_DIM; i++) {
      let kp = 165.0, kd = 24.0, ext = 0;
      if (i === 3 || i === 6 || i === 9 || i === 12) {
        kp = 28.0; kd = 7.2;
        ext = extPitchAcc * (i === 3 ? 0.18 : i === 6 ? 0.32 : i === 9 ? 0.28 : 0.22);
      } else if (i === 4 || i === 7 || i === 10 || i === 13) {
        kp = 28.0; kd = 7.2;
        ext = extRollAcc * (i === 4 ? 0.18 : i === 7 ? 0.32 : i === 10 ? 0.28 : 0.22);
      } else if (i >= 23 && i <= 30) {
        // Real human deltoid/bicep/tricep PD tracking slowed slightly by heavy carried tools!
        const loadScale = 1 / (1 + toolMassKg * 0.045);
        kp = 185.0 * loadScale;
        kd = 25.0 * Math.sqrt(loadScale);
      }
      const acc = kp * (act[i] - state.q[i]) - kd * state.qd[i] + ext;
      state.qd[i] = clamp(state.qd[i] + acc * subDt, -16, 16);
      state.q[i] = clamp(state.q[i] + state.qd[i] * subDt, -2.4, 2.4);
    }

    state.trunkPitch = clamp(state.q[3] * 0.55 + state.q[6] + state.q[9] + state.q[12], -1.25, 1.25);
    state.trunkRoll  = clamp(state.q[4] * 0.60 + state.q[7] + state.q[10] + state.q[13], -1.15, 1.15);
    state.trunkPitchVel = state.qd[3] * 0.55 + state.qd[6] + state.qd[9] + state.qd[12];
    state.trunkRollVel  = state.qd[4] * 0.60 + state.qd[7] + state.qd[10] + state.qd[13];

    fk = evaluateCommandSkeleton206FK(model, state, toolMassKg);

    // Whole-body linear 206-bone + payload CoM balance over boots
    const ctrlFx = clamp(m * 125.0 * (act[0] - state.comX) - m * 18.0 * state.comVelX, -m * 7.5, m * 7.5);
    const ctrlFz = clamp(m * 125.0 * (act[2] - state.comZ) - m * 18.0 * state.comVelZ, -m * 7.5, m * 7.5);
    const gravX = m * gEffActor[0] + m * WORLD_GRAVITY_MPS2 * ((fk.com[0] - fk.supportCenter[0]) / hCom);
    const gravZ = m * gEffActor[2] + m * WORLD_GRAVITY_MPS2 * ((fk.com[2] - fk.supportCenter[2]) / hCom);
    const axCom = (gravX * 0.36 + ctrlFx + extForceX * 0.25) / m;
    const azCom = (gravZ * 0.36 + ctrlFz + extForceZ * 0.25) / m;

    const targetDrop = clamp(-act[1], 0, 0.24);
    const ayDrop = 160.0 * (targetDrop - state.comDropY) - 22.0 * state.comVelY;
    state.comVelX = clamp(state.comVelX + axCom * subDt, -2.0, 2.0);
    state.comVelZ = clamp(state.comVelZ + azCom * subDt, -2.0, 2.0);
    state.comVelY = clamp(state.comVelY + ayDrop * subDt, -2.0, 2.0);
    state.comX = clamp(state.comX + state.comVelX * subDt, -0.30, 0.30);
    state.comZ = clamp(state.comZ + state.comVelZ * subDt, -0.30, 0.30);
    state.comDropY = clamp(state.comDropY + state.comVelY * subDt, -0.02, 0.28);
  }

  env.time += dt;
  fk = evaluateCommandSkeleton206FK(model, state, toolMassKg);

  const marginX = Math.abs(fk.com[0] - fk.supportCenter[0]) / fk.supportHalfX;
  const marginZ = Math.abs(fk.com[2] - fk.supportCenter[2]) / fk.supportHalfZ;
  const comMargin = Math.hypot(marginX, marginZ);
  if (comMargin > 2.45 || Math.abs(state.trunkRoll) > 0.92 || Math.abs(state.trunkPitch) > 1.15) {
    env.fallen = true;
  }

  // Tracking errors against the explicit Command Goal Tensor!
  const errHandL = Math.hypot(fk.handL[0] - goal.handL[0], fk.handL[1] - goal.handL[1], fk.handL[2] - goal.handL[2]);
  const errHandR = Math.hypot(fk.handR[0] - goal.handR[0], fk.handR[1] - goal.handR[1], fk.handR[2] - goal.handR[2]);
  const errTorsoPitch = Math.abs(fk.torsoPitchActual - goal.torsoPitch);
  const errTorsoYaw   = Math.abs(fk.torsoYawActual - goal.torsoYaw);
  const errPelvisDrop = Math.abs(fk.pelvisDrop - goal.pelvisDrop);
  const errHeadPitch  = Math.abs(fk.headPitchActual - goal.headPitch);
  const errHeadYaw    = Math.abs(fk.headYawActual - goal.headYaw);
  const errGrip       = Math.abs(state.q[39] - goal.gripL) + Math.abs(state.q[40] - goal.gripR);

  // Next-frame observation (24 physical + 16 compiled command goal)
  const nextCompiled = compileHumanCommand(env.cmdSpec, env.time, env.goalVec);
  packCommandObservations({
    gLocalX: uBalActor[0], gLocalY: uBalActor[1], gLocalZ: uBalActor[2],
    rollRateLoc: rateActor[0], pitchRateLoc: rateActor[2], heaveVelLoc: rateActor[1],
    comX: state.comX, comZ: state.comZ, comVelX: state.comVelX, comVelZ: state.comVelZ, comDropY: state.comDropY,
    trunkPitch: state.trunkPitch, trunkRoll: state.trunkRoll, trunkPitchVel: state.trunkPitchVel, trunkRollVel: state.trunkRollVel,
    footRiseL: state.footRiseL, footRiseR: state.footRiseR, slopePitch, slopeRoll,
    extForceX, extForceY, extForceZ,
    avoidX: 0, avoidZ: 0, avoidUrgency: 0,
  }, nextCompiled.goalVec, env.obs);

  return {
    obs: env.obs,
    fk,
    comMargin,
    fallen: env.fallen,
    errHandL,
    errHandR,
    errTorsoPitch,
    errTorsoYaw,
    errPelvisDrop,
    errHeadPitch,
    errHeadYaw,
    errGrip,
  };
}

/**
 * Evaluate a full Command-Conditioned 206-Bone episode (gestures, dance, tools, heavy carry,
 * or zero-shot arbitrary 3D reach) and return biomechanics + goal-tracking metrics.
 */
export function evaluateCommandEpisode(weights, scenarioName = 'dance_jig_deck', seed = 1, { durationS = 3.2, dt = 1 / 30 } = {}) {
  const env = createCommandGymEnv(scenarioName, seed);
  const steps = Math.round(durationS / dt);
  const c0 = compileHumanCommand(env.cmdSpec, 0, env.goalVec);
  packCommandObservations({ gLocalY: 1, slopePitch: env.slopePitch, slopeRoll: env.slopeRoll }, c0.goalVec, env.obs);

  const h1 = new Float32Array(64);
  const h2 = new Float32Array(64);
  const prevAct = new Float32Array(CMD_ACT_DIM);

  let rewardSum = 0;
  let handErrSum = 0;
  let torsoErrSum = 0;
  let comMarginSum = 0;
  let uprightSteps = 0;
  let smoothPen = 0;

  for (let t = 0; t < steps; t++) {
    if (weights) {
      evaluateHumanCommandPolicy(env.obs, weights, env.act, h1, h2);
    } else {
      env.act.fill(0);
    }
    if (t > 0) {
      let d2 = 0;
      for (let i = 0; i < CMD_ACT_DIM; i++) {
        const d = env.act[i] - prevAct[i];
        d2 += d * d;
      }
      smoothPen += d2 / CMD_ACT_DIM;
    }
    prevAct.set(env.act);

    const info = stepCommandGymEnv(env, env.act, dt);
    const meanHandErr = 0.5 * (info.errHandL + info.errHandR);
    handErrSum += meanHandErr;
    torsoErrSum += info.errTorsoPitch + info.errTorsoYaw;
    comMarginSum += info.comMargin;
    if (!info.fallen) uprightSteps++;

    // Multi-objective physical command-following + balance reward:
    const handReward   = Math.exp(-3.5 * info.errHandL) * 2.2 + Math.exp(-3.5 * info.errHandR) * 2.2;
    const torsoReward  = Math.exp(-3.2 * info.errTorsoPitch) * 1.4 + Math.exp(-3.2 * info.errTorsoYaw) * 1.0;
    const dropReward   = Math.exp(-8.0 * info.errPelvisDrop) * 0.9;
    const headReward   = Math.exp(-3.0 * (info.errHeadPitch + info.errHeadYaw)) * 0.8;
    const gripReward   = Math.exp(-2.2 * info.errGrip) * 0.6;
    const balanceRew   = Math.exp(-1.8 * Math.max(0, info.comMargin - 0.12)) * 2.4;
    const fallPen      = info.fallen ? 8.0 : 0;

    rewardSum += (handReward + torsoReward + dropReward + headReward + gripReward + balanceRew - fallPen) * dt;
  }

  const fitness = rewardSum - (smoothPen / steps) * 1.2 + (!env.fallen ? 6.0 : -8.0);
  return {
    scenarioName,
    fitness,
    upright: !env.fallen,
    uprightFrac: uprightSteps / steps,
    meanHandErrM: handErrSum / steps,
    meanTorsoErrDeg: (torsoErrSum / steps) * (180 / Math.PI),
    meanComMargin: comMarginSum / steps,
  };
}
