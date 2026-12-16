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
} from './world-physics-core.js';
import {
  MOTOR_ACT_DIM,
  MOTOR_OBS_DIM,
  packMotorObservations,
  evaluateHumanMotorPolicy,
} from './human-motor-policy.js';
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
