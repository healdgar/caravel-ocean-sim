// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Live Runtime Controller for Waterworld's 91-DOF Cinematic Zero-Clip Torque-Driven Humanoid
// (47-DOF Floating-Base Featherstone ABA Body + 44-DOF Modular Dexterous Hand/Finger Tendon Engine).
// Connects high-level locomotion/grasp/payload intent + real Waterworld surfaces, obstacles, and
// ship non-inertial gravity to:
//   1. Exact 200 Hz 47-DOF Featherstone ABA body dynamics (js/biped-torque-sim.js)
//   2. Exact 200 Hz 44-DOF anatomical hand/finger tendon dynamics (js/hand-torque-sim.js)
//   3. Trained 50 Hz 108->41 bilaterally-symmetric neural policy (js/biped-torque-policy.js)
//   4. Compact 13-Op GPU pose emission (CREW_SOLVE_OP.torquePose, 103 floats) + physical 3-DOF skull eye pose.

import {
  BIPED_NUM_JOINTS,
  BIPED_J,
  BIPED_BODY,
  BIPED_JOINT_SPECS,
  BIPED_SUBSTEP_DT,
  BIPED_CONTROL_DT,
  buildBipedTorqueModel,
  createBipedTorqueState,
  resetBipedTorqueState,
  stepBipedTorqueControl,
  updateBipedKinematics,
  setBipedPayload,
} from './biped-torque-sim.js';
import {
  createHandsTorqueState,
  resetHandsTorqueState,
  stepHandsTorque,
  packHandSummary,
} from './hand-torque-sim.js';
import {
  BIPED_OBS_DIM,
  BIPED_ACT_DIM,
  BIPED_ACT_SCALE,
  bipedActionScale,
  bipedPelvisHeading,
  bipedGaitFrequencyHz,
  bipedSpinalCpgQ,
  applyBipedVestibularNeckQ,
  packBipedObservations,
  evaluateBipedTorquePolicy,
} from './biped-torque-policy.js';
import { HUMAN_BIPED_TORQUE_WEIGHTS } from './models/human-biped-torque-weights.js';
import {
  GETUP_OBS_DIM,
  GETUP_ACT_DIM,
  GETUP_ACT_ALPHA,
  createBipedRightingState,
  resetBipedRightingState,
  stepBipedRightingReflexQ,
  packBipedGetUpObservations,
  mapGetUpActionToTargetQ,
  evaluateBipedGetUpPolicy,
} from './biped-getup-policy.js';
import { HUMAN_BIPED_GETUP_WEIGHTS } from './models/human-biped-getup-weights.js';
import { WORLD_GRAVITY_MPS2, COBBLE_FRICTION, DECK_FRICTION_DRY, DECK_FRICTION_WET } from './world-physics-core.js';

export const BIPED_TORQUE_PAYLOAD_FLOATS = 103; // 1 opcode + 103 floats = 104 floats = 13 Op entries!

const ctrlClamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const ctrlWrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function mat3ToQuat(R, off, out, oOff = 0) {
  const r0 = R[off + 0], r1 = R[off + 1], r2 = R[off + 2];
  const r3 = R[off + 3], r4 = R[off + 4], r5 = R[off + 5];
  const r6 = R[off + 6], r7 = R[off + 7], r8 = R[off + 8];
  const tr = r0 + r4 + r8;
  let qx, qy, qz, qw;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    qx = (r7 - r5) / s; qy = (r2 - r6) / s; qz = (r3 - r1) / s; qw = 0.25 * s;
  } else if (r0 > r4 && r0 > r8) {
    const s = Math.sqrt(1 + r0 - r4 - r8) * 2;
    qx = 0.25 * s; qy = (r1 + r3) / s; qz = (r2 + r6) / s; qw = (r7 - r5) / s;
  } else if (r4 > r8) {
    const s = Math.sqrt(1 + r4 - r0 - r8) * 2;
    qx = (r1 + r3) / s; qy = 0.25 * s; qz = (r5 + r7) / s; qw = (r2 - r6) / s;
  } else {
    const s = Math.sqrt(1 + r8 - r0 - r4) * 2;
    qx = (r2 + r6) / s; qy = (r5 + r7) / s; qz = 0.25 * s; qw = (r3 - r1) / s;
  }
  const n = Math.hypot(qx, qy, qz, qw) || 1;
  out[oOff + 0] = qx / n; out[oOff + 1] = qy / n; out[oOff + 2] = qz / n; out[oOff + 3] = qw / n;
}

function qMul(a, b, out, oOff = 0) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[oOff + 0] = aw * bx + ax * bw + ay * bz - az * by;
  out[oOff + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[oOff + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[oOff + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

export function createBipedTorqueController({ sex = 'male', x = 0, y = null, z = 0, yaw = 0, weights = null } = {}) {
  const model = buildBipedTorqueModel({ sex });
  const state = createBipedTorqueState(model, { x, y, z, yaw });
  const hands = createHandsTorqueState();
  const targetQ = new Float32Array(BIPED_ACT_DIM);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) targetQ[j] = BIPED_JOINT_SPECS[j].def;
  return {
    model,
    state,
    hands,
    weights: weights ?? HUMAN_BIPED_TORQUE_WEIGHTS,
    getUpWeights: HUMAN_BIPED_GETUP_WEIGHTS,
    obs: new Float32Array(BIPED_OBS_DIM),
    rawAct: new Float32Array(BIPED_ACT_DIM),
    filtAct: new Float32Array(BIPED_ACT_DIM),
    baseQ: new Float32Array(BIPED_ACT_DIM),
    targetQ,
    getUpObs: new Float32Array(GETUP_OBS_DIM),
    getUpRawAct: new Float32Array(GETUP_ACT_DIM),
    getUpFiltAct: new Float32Array(GETUP_ACT_DIM),
    getUpBaseQ: new Float32Array(BIPED_NUM_JOINTS),
    rightingState: createBipedRightingState(),
    accumDt: 0,
    policyAccumDt: BIPED_CONTROL_DT,
    passive: false,
    jumpTimer: 0,
    catchStepTimer: 0,
    catchStepCooldown: 0,
    catchStepHeading: 0,
    recoverTimer: 0,
    getUpActive: false,
    getUpTime: 0,
    getUpStoodStreak: 0,
    postStandCalmTimer: 0,
    neckFiltP: 0,
    neckFiltR: 0,
    neckFiltY: 0,
    cmdSpeed: 0,
    effCmdSpeed: 0,
    cmdYawRate: 0,
    lastGroundY: y != null ? y - model.standPelvisY : 0,
    lastSlopePitch: 0,
    lastSlopeRoll: 0,
    seaSwell: 0,
    filtGravity: [0, -WORLD_GRAVITY_MPS2, 0],
    filtGravityInit: false,
    handPresetL: null,
    handPresetR: null,
    // Pre-allocated scratch for 13-Op GPU pose emission (104 floats including opcode at [0])
    opPayload: new Float32Array(BIPED_TORQUE_PAYLOAD_FLOATS),
    _qInvY: new Float32Array(4),
    _qFootL: new Float32Array(4),
    _qFootR: new Float32Array(4),
    _qHead: new Float32Array(4),
    _qHandL: new Float32Array(4),
    _qHandR: new Float32Array(4),
    _qUpArmL: new Float32Array(4),
    _qUpArmR: new Float32Array(4),
    _qThighL: new Float32Array(4),
    _qThighR: new Float32Array(4),
  };
}

export function resetBipedTorqueController(ctrl, opts = {}) {
  if (!ctrl) return ctrl;
  resetBipedTorqueState(ctrl.state, opts);
  resetHandsTorqueState(ctrl.hands);
  ctrl.filtAct.fill(0);
  ctrl.rawAct.fill(0);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) ctrl.targetQ[j] = BIPED_JOINT_SPECS[j].def;
  ctrl.accumDt = 0;
  ctrl.policyAccumDt = BIPED_CONTROL_DT;
  ctrl.jumpTimer = 0;
  ctrl.catchStepTimer = 0;
  ctrl.catchStepCooldown = 0;
  ctrl.catchStepHeading = opts.yaw ?? 0;
  ctrl.recoverTimer = 0;
  ctrl.getUpActive = false;
  ctrl.getUpTime = 0;
  ctrl.getUpStoodStreak = 0;
  ctrl.postStandCalmTimer = 0;
  ctrl.getUpFiltAct.fill(0);
  ctrl.getUpRawAct.fill(0);
  resetBipedRightingState(ctrl.rightingState, ctrl.state);
  ctrl.neckFiltP = 0;
  ctrl.neckFiltR = 0;
  ctrl.neckFiltY = 0;
  ctrl.cmdSpeed = 0;
  ctrl.effCmdSpeed = 0;
  ctrl.cmdYawRate = 0;
  ctrl.seaSwell = opts.seaSwell ?? 0;
  ctrl.filtGravity[0] = 0; ctrl.filtGravity[1] = -WORLD_GRAVITY_MPS2; ctrl.filtGravity[2] = 0;
  ctrl.filtGravityInit = false;
  ctrl.lastGroundY = opts.groundY ?? 0;
  return ctrl;
}

/**
 * Shared flush-sole athletic sea-legs deck initializer (One Shared Core for both Captain & Deck Crew!).
 * Aligns pelvis gently into felt gravity over the balls of the feet while matching ankle angles so both
 * boot soles land 100% flat on the curved/rolling oak deck (zero heel-tipping on spawn!).
 */
export function initDeckTorqueStance(ctrl, { x = 0, z = 0, yaw = 0, groundY = 0, surface = null, gravity = null, seaSwell = 0.20 } = {}) {
  if (!ctrl) return ctrl;
  const gE = gravity ?? [0, -WORLD_GRAVITY_MPS2, 0];
  const gNorm = Math.hypot(gE[0], gE[1], gE[2]) || WORLD_GRAVITY_MPS2;
  const ugx = -gE[0] / gNorm, ugy = Math.max(0.25, -gE[1] / gNorm), ugz = -gE[2] / gNorm;
  const ch = Math.cos(yaw), sh = Math.sin(yaw);
  const gtx = ugx / ugy, gtz = ugz / ugy;
  const sp = ctrlClamp(Math.atan(gtx * sh + gtz * ch), -0.36, 0.36);
  const sr = ctrlClamp(Math.atan(gtx * ch - gtz * sh), -0.36, 0.36);
  const sny = Math.max(0.25, surface?.ny ?? 1);
  const ssx = -(surface?.nx ?? 0) / sny, ssz = -(surface?.nz ?? 0) / sny;
  const surfFwd = ctrlClamp(Math.atan(ssx * sh + ssz * ch), -0.32, 0.32);
  const surfLat = ctrlClamp(Math.atan(ssx * ch - ssz * sh), -0.30, 0.30);
  bipedSpinalCpgQ(0, 0, ctrl.baseQ, 0, sr, 0, seaSwell);
  const kCamL = ctrlClamp(ctrl.baseQ[BIPED_J.KNEE_L] + surfLat * 1.55, 0.08, 0.92);
  const kCamR = ctrlClamp(ctrl.baseQ[BIPED_J.KNEE_R] - surfLat * 1.55, 0.08, 0.92);
  ctrl.baseQ[BIPED_J.KNEE_L] = kCamL;
  ctrl.baseQ[BIPED_J.KNEE_R] = kCamR;
  const cL = kCamL - BIPED_JOINT_SPECS[BIPED_J.KNEE_L].def;
  const cR = kCamR - BIPED_JOINT_SPECS[BIPED_J.KNEE_R].def;
  ctrl.baseQ[BIPED_J.HIP_L_PITCH] = BIPED_JOINT_SPECS[BIPED_J.HIP_L_PITCH].def + cL * 0.50;
  ctrl.baseQ[BIPED_J.HIP_R_PITCH] = BIPED_JOINT_SPECS[BIPED_J.HIP_R_PITCH].def + cR * 0.50;
  const pelvPitch = ctrlClamp(sp * 0.85 + 0.03 + Math.min(0.05, Math.abs(sr) * 0.18) + Math.min(0, surfFwd) * 0.22, -0.14, 0.21);
  const pelvRoll = ctrlClamp(-sr * 0.35, -0.18, 0.18);
  ctrl.baseQ[BIPED_J.ANKLE_L_PITCH] = ctrlClamp(kCamL - ctrl.baseQ[BIPED_J.HIP_L_PITCH] + pelvPitch + surfFwd, -0.82, 0.65);
  ctrl.baseQ[BIPED_J.ANKLE_R_PITCH] = ctrlClamp(kCamR - ctrl.baseQ[BIPED_J.HIP_R_PITCH] + pelvPitch + surfFwd, -0.82, 0.65);
  ctrl.baseQ[BIPED_J.ANKLE_L_ROLL] = ctrlClamp(ctrl.baseQ[BIPED_J.ANKLE_L_ROLL] + surfLat * 0.92, -0.44, 0.44);
  ctrl.baseQ[BIPED_J.ANKLE_R_ROLL] = ctrlClamp(ctrl.baseQ[BIPED_J.ANKLE_R_ROLL] - surfLat * 0.92, -0.44, 0.44);
  return resetBipedTorqueController(ctrl, { x, z, yaw, pitch: pelvPitch, roll: pelvRoll, qInit: ctrl.baseQ, groundY, seaSwell });
}

/**
 * Closed-loop Vestibulo-Collic Reflex (VCR) + Optokinetic Gaze Stabilizer:
 * Computes biological cervical muscle target angles (NECK_PITCH, NECK_ROLL, NECK_YAW) directly from
 * live thorax orientation R_w[THORAX] vs felt gravity uGrav and desired travel/gaze heading, so the
 * skull stays level with the horizon and tracks where the human is walking, running, or looking —
 * driven 100% by real cervical PD torques through Featherstone ABA!
 */
function applyVestibularHeadGaze(ctrl, st, ugx, ugy, ugz, gazeHeading, gazePitch = 0) {
  applyBipedVestibularNeckQ(st, ugx, ugy, ugz, gazeHeading, gazePitch, ctrl.targetQ);
}

/**
 * Step the live 91-DOF zero-clip torque-driven humanoid controller (47-DOF body + 44-DOF hands) by `dt` seconds.
 * Pure Featherstone contact physics: setting `passive: true` zeroes all muscle torques and lets gravity
 * collapse the skeleton directly onto the ground/deck.
 */
export function stepBipedTorqueController(ctrl, input = {}, rawDt = 1 / 60) {
  if (!ctrl) return ctrl;
  const dt = ctrlClamp(Number.isFinite(rawDt) ? rawDt : 1 / 60, 0, 0.05);
  const st = ctrl.state;
  const sampleSurface = input.sampleSurface ?? null;
  const sampleObstacle = input.sampleObstacle ?? null;
  const rawGravity = input.gravity ?? [0, -WORLD_GRAVITY_MPS2, 0];
  const passive = input.passive != null ? Boolean(input.passive) : ctrl.passive;
  ctrl.passive = passive;

  if (input.payload) setBipedPayload(st, input.payload);

  const cmdSpeed = ctrlClamp(Number(input.cmdSpeed) || 0, 0, 9.2);
  const inputYawRate = Number.isFinite(input.cmdYawRate) ? input.cmdYawRate : 0;
  ctrl.cmdSpeed = cmdSpeed;
  ctrl.cmdYawRate = inputYawRate;

  if (input.jumpPressed && !passive && !st.fallen && (st.footContactL || st.footContactR) && ctrl.jumpTimer <= 0) {
    // Real physical countermovement crouch-and-spring jump (0.32 s: 0.14 s crouch + 0.18 s explosive triple extension; ZERO skyhook!)
    ctrl.jumpTimer = 0.32;
  }

  // Exact frame-rate-independent 50 Hz control lockstep (1 policy tick + 4 x 200 Hz ABA substeps).
  // Every kinematic refresh, vestibular filter, recovery timer, and hand step runs INSIDE this loop
  // so 30 fps, 50 fps, 60 fps, and 120 fps produce bit-identical trajectories!
  ctrl.accumDt += dt;
  const subEnv = {
    dt: BIPED_SUBSTEP_DT,
    gravity: rawGravity,
    sampleSurface,
    sampleObstacle,
    externalForcePelvis: input.externalForcePelvis ?? null,
    externalForceThorax: input.externalForceThorax ?? null,
    externalForceHandL: input.externalForceHandL ?? null,
    externalForceHandR: input.externalForceHandR ?? null,
    ageYears: input.ageYears ?? ctrl.ageYears ?? null,
    passive,
  };

  let guard = 4;
  while (ctrl.accumDt >= BIPED_CONTROL_DT - 1e-9 && guard-- > 0) {
    ctrl.accumDt -= BIPED_CONTROL_DT;

    // Vestibular otolith perception filter runs at fixed 50 Hz; ABA physics integrates true unfiltered rawGravity!
    let sensedGravity = rawGravity;
    if (input.gravity) {
      const gA = ctrl.filtGravityInit ? (1 - Math.exp(-BIPED_CONTROL_DT / 0.08)) : 1;
      ctrl.filtGravity[0] += (rawGravity[0] - ctrl.filtGravity[0]) * gA;
      ctrl.filtGravity[1] += (ctrlClamp(rawGravity[1], -14.0, -5.5) - ctrl.filtGravity[1]) * gA;
      ctrl.filtGravity[2] += (rawGravity[2] - ctrl.filtGravity[2]) * gA;
      ctrl.filtGravityInit = true;
      sensedGravity = ctrl.filtGravity;
    }

    const gNorm = Math.hypot(sensedGravity[0], sensedGravity[1], sensedGravity[2]) || WORLD_GRAVITY_MPS2;
    const ugx = -sensedGravity[0] / gNorm, ugy = Math.max(0.25, -sensedGravity[1] / gNorm), ugz = -sensedGravity[2] / gNorm;

    if (st.fallen && !passive) {
      ctrl.recoverTimer += BIPED_CONTROL_DT;
      const fallSpd = Math.hypot(st.comVelWorld[0], st.comVelWorld[1], st.comVelWorld[2]);
      if (!ctrl.getUpActive && ((ctrl.recoverTimer > 0.45 && fallSpd < 1.1) || ctrl.recoverTimer > 1.15)) {
        ctrl.getUpActive = true;
        ctrl.getUpTime = 0;
        ctrl.getUpStoodStreak = 0;
        ctrl.getUpFiltAct.fill(0);
        resetBipedRightingState(ctrl.rightingState, st);
      } else if (ctrl.getUpActive) {
        ctrl.getUpTime += BIPED_CONTROL_DT;
      }
    } else {
      ctrl.recoverTimer = 0;
      ctrl.getUpActive = false;
      ctrl.getUpTime = 0;
      ctrl.getUpStoodStreak = 0;
    }

    const tickSurf = sampleSurface ? sampleSurface(st.pos[0], st.pos[2]) : { y: 0, nx: 0, ny: 1, nz: 0, mu: COBBLE_FRICTION };
    const tickGroundY = Number.isFinite(tickSurf?.y) ? tickSurf.y : 0;
    ctrl.lastGroundY = tickGroundY;
    const tickHeading = bipedPelvisHeading(st);
    const tch = Math.cos(tickHeading), tsh = Math.sin(tickHeading);
    const tny = Math.max(0.25, tickSurf?.ny ?? 1);
    // Separate true felt-gravity plumb tilt (ug/ugy, which sets Newtonian CoM equilibrium!) from
    // static curved-deck camber/sheer slope (-n_surf/ny, which sets boot-sole ankle conformity ONLY!).
    const gravTiltX = ugx / ugy, gravTiltZ = ugz / ugy;
    const surfSlopeX = -(tickSurf?.nx ?? 0) / tny, surfSlopeZ = -(tickSurf?.nz ?? 0) / tny;
    const tgx = surfSlopeX + gravTiltX;
    const tgz = surfSlopeZ + gravTiltZ;
    const gravFwd = gravTiltX * tsh + gravTiltZ * tch;
    const gravLat = gravTiltX * tch - gravTiltZ * tsh;
    const surfFwd = ctrlClamp(Math.atan(surfSlopeX * tsh + surfSlopeZ * tch), -0.34, 0.34);
    const surfLat = ctrlClamp(Math.atan(surfSlopeX * tch - surfSlopeZ * tsh), -0.32, 0.32);
    const tickSlopeP = ctrlClamp(Math.atan(tgx * tsh + tgz * tch), -0.45, 0.45);
    const tickSlopeR = ctrlClamp(Math.atan(tgx * tch - tgz * tsh), -0.38, 0.38);
    ctrl.lastSlopePitch = tickSlopeP;
    ctrl.lastSlopeRoll = tickSlopeR;
    // Vestibular sea-swell memory: opens sea-legs promptly on rolling waves & holds wide stance across wave zero-crossings!
    const instTilt = Math.hypot(Math.atan(gravLat), Math.atan(gravFwd));
    if (instTilt > ctrl.seaSwell) ctrl.seaSwell += (instTilt - ctrl.seaSwell) * 0.35;
    else ctrl.seaSwell *= Math.exp(-BIPED_CONTROL_DT / 8.0);
    if (input.seaSwell != null) ctrl.seaSwell = Math.max(ctrl.seaSwell, input.seaSwell);

    if (ctrl.postStandCalmTimer > 0) ctrl.postStandCalmTimer = Math.max(0, ctrl.postStandCalmTimer - BIPED_CONTROL_DT);
    // Nashner Protective Stepping Strategy (real human balance reflex on pitching decks!):
    // When a steep wave swell (> ~7.5 deg) drives the live Extrapolated Capture Point past the planted
    // foot polygon (where static ankle/hip torque alone cannot arrest tipping by Newton's laws), trigger a
    // brief real bipedal catch-step through the trained 91-DOF torque policy into the fall direction!
    let stepCmdSpeed = cmdSpeed;
    let stepDesiredHeading = input.desiredHeading;
    if (!passive && !st.fallen && ctrl.seaSwell > 0.05 && cmdSpeed < 0.08 && (st.footContactL || st.footContactR)) {
      const fxC = 0.5 * (st.footPosL[0] + st.footPosR[0]);
      const fzC = 0.5 * (st.footPosL[2] + st.footPosR[2]);
      const hPC = Math.max(0.5, st.pos[1] - tickGroundY);
      const cpX = (st.comWorld[0] - fxC) + 0.30 * st.comVelWorld[0] - gravTiltX * hPC;
      const cpZ = (st.comWorld[2] - fzC) + 0.30 * st.comVelWorld[2] - gravTiltZ * hPC;
      const cpFwd = cpX * tsh + cpZ * tch;
      const cpLat = cpX * tch - cpZ * tsh;
      const vFwdC = st.comVelWorld[0] * tsh + st.comVelWorld[2] * tch;
      const pickClearStepDir = (prefDir) => {
        if (!sampleObstacle) return prefDir;
        const obs = sampleObstacle(
          st.pos[0] + Math.sin(prefDir) * 0.65,
          st.pos[1],
          st.pos[2] + Math.cos(prefDir) * 0.65,
          0.28,
        );
        if (!obs) return prefDir;
        // Obstacle (breastwork rail / bulwark / mast) ahead: probe BOTH wall tangents at 0.75 m so we NEVER slide into a bulwark corner!
        const tx1 = obs.nz, tz1 = -obs.nx;
        const prefSign = (tx1 * cpX + tz1 * cpZ) >= 0 ? 1 : -1;
        for (const sgn of [prefSign, -prefSign]) {
          const tx = tx1 * sgn, tz = tz1 * sgn;
          const tDir = Math.atan2(tx, tz);
          const dYaw = ctrlWrap(tDir - tickHeading);
          if (Math.abs(dYaw) > 0.95) continue;
          const tObs = sampleObstacle(
            st.pos[0] + Math.sin(tDir) * 0.75,
            st.pos[1],
            st.pos[2] + Math.cos(tDir) * 0.75,
            0.28,
          );
          if (!tObs) return tickHeading + ctrlClamp(dYaw, -0.60, 0.60);
        }
        return null;
      };
      const cpThr = 0.22 * (st.model.standPelvisY / 0.94);
      if (ctrl.catchStepCooldown > 0) ctrl.catchStepCooldown = Math.max(0, ctrl.catchStepCooldown - BIPED_CONTROL_DT);
      if (ctrl.catchStepTimer > 0) {
        ctrl.catchStepTimer = Math.max(0, ctrl.catchStepTimer - BIPED_CONTROL_DT);
        const clearDir = pickClearStepDir(ctrl.catchStepHeading);
        if (clearDir == null || (cpFwd < 0.070 && vFwdC < 0.24)) {
          ctrl.catchStepTimer = 0;
          ctrl.catchStepCooldown = clearDir == null ? 0.45 : 0.22;
        } else {
          ctrl.catchStepHeading = clearDir;
          if (ctrl.catchStepTimer <= 0) ctrl.catchStepCooldown = 0.20;
        }
      } else if (ctrl.catchStepCooldown <= 0 && cpFwd > cpThr && vFwdC > 0.18) {
        // Pure forward capture-point escape (steep bow-down swell past toes): take 1 compact ~22 cm catch-step
        // aligned within +/-20 deg of current facing, probing open tangents so we never run into a rail or corner!
        const rawDir = Math.atan2(cpX, cpZ);
        const candDir = tickHeading + ctrlClamp(ctrlWrap(rawDir - tickHeading), -0.35, 0.35);
        const clearDir = pickClearStepDir(candDir);
        if (clearDir != null) {
          ctrl.catchStepTimer = 0.24;
          ctrl.catchStepHeading = clearDir;
        }
      }
      if (ctrl.catchStepTimer > 0) {
        stepCmdSpeed = ctrlClamp(cpFwd * 4.5, 0.72, 0.96);
        stepDesiredHeading = ctrl.catchStepHeading;
      }
    } else {
      ctrl.catchStepTimer = 0;
      ctrl.catchStepCooldown = 0;
    }

    let tickYawRate = inputYawRate;
    if (Number.isFinite(stepDesiredHeading)) {
      const errYaw = ctrlWrap(stepDesiredHeading - tickHeading);
      const absErr = Math.abs(errYaw);
      // Real human turning mechanics: moderate forward pace during sharp >30-deg turns (e.g. pressing D/A/S
      // or W+Shift+D) and bound yaw rate inside trained cobblestone centripetal traction (|yawRate| <= 0.95 rad/s)!
      if (ctrl.seaSwell <= 0.05 && stepCmdSpeed >= 0.12 && ctrl.catchStepTimer <= 0 && absErr > 0.42) {
        const turnPace = Math.max(0.45, Math.cos(Math.min(Math.PI * 0.5, (absErr - 0.35) * 0.78)));
        stepCmdSpeed = Math.min(stepCmdSpeed, Math.max(1.30, stepCmdSpeed * turnPace));
      }
      const movingNow = stepCmdSpeed >= 0.12 || ctrl.effCmdSpeed >= 0.12;
      if (movingNow) {
        const spdRef = Math.max(1.25, Math.max(stepCmdSpeed, ctrl.effCmdSpeed));
        const maxYaw = ctrl.seaSwell > 0.05 ? 1.7 : ctrlClamp(2.05 / spdRef, 0.58, 0.95);
        tickYawRate = ctrlClamp(errYaw * (ctrl.seaSwell > 0.05 ? 3.4 : 2.6), -maxYaw, maxYaw);
      } else if (ctrl.seaSwell <= 0.05 && ctrl.postStandCalmTimer <= 0) {
        // Gentle standing pivot so mouse-turn in 1st-person never wrenches planted boots off the ground!
        tickYawRate = absErr > 0.22 ? ctrlClamp(errYaw * 1.15, -0.55, 0.55) : 0;
      } else {
        tickYawRate = absErr > 0.45 ? ctrlClamp(errYaw * 0.55, -0.35, 0.35) : 0;
      }
    }
    ctrl.cmdYawRate = tickYawRate;

    const maxDv = (ctrl.catchStepTimer > 0 ? 4.8 : (stepCmdSpeed > ctrl.effCmdSpeed ? 4.2 : 5.2)) * BIPED_CONTROL_DT;
    const dvCmd = stepCmdSpeed - ctrl.effCmdSpeed;
    ctrl.effCmdSpeed += ctrlClamp(dvCmd, -maxDv, maxDv);
    if (stepCmdSpeed < 0.05 && ctrl.effCmdSpeed < 0.08) ctrl.effCmdSpeed = 0;
    const effSpd = ctrl.effCmdSpeed;

    const isRecovering = Boolean(st.fallen && !passive && ctrl.getUpActive);
    subEnv.recovering = isRecovering;
    // Active abdominal / IAP core bracing (Cholewicki & McGill 1996): 1.0 Valsalva plank rigidity during floor push-up/downward-dog/stand-up (stages >= 3),
    // gentle 0.20 during floor log-roll (stages 0..2), physiological 0.42..0.88 postural/sprint core tone during gait & swells, 0 when passive!
    const getUpStg = ctrl.rightingState?.stage ?? -1;
    subEnv.coreBrace = passive ? 0 : (isRecovering ? (getUpStg >= 3 ? 1.0 : 0.20) : ctrlClamp(0.42 + Math.min(effSpd, 6.0) * 0.065 + ctrl.seaSwell * 1.4, 0.42, 0.88));

    if (!passive && !st.fallen) {
      packBipedObservations(st, {
        groundY: tickGroundY,
        cmdSpeed: effSpd,
        cmdYawRate: tickYawRate,
        slopePitch: tickSlopeP,
        slopeRoll: tickSlopeR,
        gravity: sensedGravity,
      }, ctrl.obs);
      evaluateBipedTorquePolicy(ctrl.obs, ctrl.weights, ctrl.targetQ, ctrl.rawAct, st.gaitPhase, effSpd, tickYawRate, tickSlopeR, tickSlopeP, ctrl.seaSwell);
      bipedSpinalCpgQ(st.gaitPhase, effSpd, ctrl.baseQ, tickYawRate, tickSlopeR, tickSlopeP, ctrl.seaSwell);
      for (let k = 0; k < BIPED_ACT_DIM; k++) {
        const aC = ctrlClamp(ctrl.rawAct[k], -1.15, 1.15);
        ctrl.filtAct[k] = 0.65 * aC + 0.35 * ctrl.filtAct[k];
        const sp = BIPED_JOINT_SPECS[k];
        const qT = ctrl.baseQ[k] + ctrl.filtAct[k] * bipedActionScale(k, ctrl.filtAct[k], stepCmdSpeed, tickYawRate, ctrl.seaSwell);
        // Soft target overdrive (+/-0.30 rad) lets straight knees & elbows recruit full muscle torque against stiff unilateral ligament stops!
        ctrl.targetQ[k] = ctrlClamp(qT, sp.min - 0.30, sp.max + 0.30);
      }
      // Physical countermovement crouch-and-spring jump (100% foot-ground reaction impulse, zero external skyhook!)
      if (ctrl.jumpTimer > 0) {
        ctrl.jumpTimer = Math.max(0, ctrl.jumpTimer - BIPED_CONTROL_DT);
        if (ctrl.jumpTimer > 0.18) {
          // Countermovement eccentric crouch + arm backswing
          ctrl.targetQ[BIPED_J.HIP_L_PITCH] = 1.05; ctrl.targetQ[BIPED_J.HIP_R_PITCH] = 1.05;
          ctrl.targetQ[BIPED_J.KNEE_L] = 1.25; ctrl.targetQ[BIPED_J.KNEE_R] = 1.25;
          ctrl.targetQ[BIPED_J.ANKLE_L_PITCH] = 0.42; ctrl.targetQ[BIPED_J.ANKLE_R_PITCH] = 0.42;
          ctrl.targetQ[BIPED_J.LUMBAR_PITCH] = 0.32;
          ctrl.targetQ[BIPED_J.SHOULDER_L_PITCH] = -0.65; ctrl.targetQ[BIPED_J.SHOULDER_R_PITCH] = -0.65;
        } else if (st.footContactL || st.footContactR) {
          // Explosive concentric triple-extension push-off + upward arm swing
          ctrl.targetQ[BIPED_J.HIP_L_PITCH] = -0.18; ctrl.targetQ[BIPED_J.HIP_R_PITCH] = -0.18;
          ctrl.targetQ[BIPED_J.KNEE_L] = 0.03; ctrl.targetQ[BIPED_J.KNEE_R] = 0.03;
          ctrl.targetQ[BIPED_J.ANKLE_L_PITCH] = -0.72; ctrl.targetQ[BIPED_J.ANKLE_R_PITCH] = -0.72;
          ctrl.targetQ[BIPED_J.LUMBAR_PITCH] = -0.05;
          ctrl.targetQ[BIPED_J.SHOULDER_L_PITCH] = 1.45; ctrl.targetQ[BIPED_J.SHOULDER_R_PITCH] = 1.45;
        }
      }
      // Closed-loop Vestibular Nashner Ankle+Hip Sea-Legs Pitch & Roll Reflex + Quiet-Stance Balance (One Shared Core!):
      // Full 2-axis (pitch + lateral roll) Nashner balance on rolling/pitching ship decks (seaSwell > 0.05); gentle quiet-double-stance
      // ankle stabilization on flat land ONLY when standing still on both boots (comSpd < 0.25 — zero effect on walk/brake/push-toppling!).
      const quietFlatStand = ctrl.seaSwell <= 0.05 && cmdSpeed < 0.05 && effSpd < 0.05
        && st.footContactL && st.footContactR && Math.hypot(st.comVelWorld[0], st.comVelWorld[2]) < 0.25;
      if (stepCmdSpeed < 0.08 && effSpd < 0.08 && ctrl.catchStepTimer <= 0 && (ctrl.seaSwell > 0.05 || quietFlatStand) && (st.footContactL || st.footContactR)) {
        const fx = 0.5 * (st.footPosL[0] + st.footPosR[0]);
        const fz = 0.5 * (st.footPosL[2] + st.footPosR[2]);
        const dx = st.comWorld[0] - fx, dz = st.comWorld[2] - fz;
        const comFwd = dx * tsh + dz * tch;
        const vFwd = st.comVelWorld[0] * tsh + st.comVelWorld[2] * tch;
        const hP = Math.max(0.5, st.pos[1] - tickGroundY);
        const gFwd = tgx * tsh + tgz * tch;
        const isDeck = ctrl.seaSwell > 0.05;
        if (!isDeck) {
          // Gentle flat-land quiet double-stance stabilization (zero effect on walk/brake/push-toppling!)
          const errFwd = (comFwd - 0.015) + 0.30 * vFwd;
          const dAnk = ctrlClamp(-2.6 * errFwd, -0.22, 0.22);
          const dHip = ctrlClamp(-0.9 * errFwd, -0.18, 0.22);
          ctrl.targetQ[BIPED_J.ANKLE_L_PITCH] = ctrlClamp(ctrl.targetQ[BIPED_J.ANKLE_L_PITCH] + dAnk, -0.82, 0.65);
          ctrl.targetQ[BIPED_J.ANKLE_R_PITCH] = ctrlClamp(ctrl.targetQ[BIPED_J.ANKLE_R_PITCH] + dAnk, -0.82, 0.65);
          ctrl.targetQ[BIPED_J.HIP_L_PITCH]   = ctrlClamp(ctrl.targetQ[BIPED_J.HIP_L_PITCH]   + dHip, -0.36, 1.85);
          ctrl.targetQ[BIPED_J.HIP_R_PITCH]   = ctrlClamp(ctrl.targetQ[BIPED_J.HIP_R_PITCH]   + dHip, -0.36, 1.85);
        } else {
          // 2-axis Shipboard Sea-Legs Exact Closed-Form Parallelogram + Vestibular Nashner Balance:
          // CoM balances along TRUE FELT GRAVITY (gravFwd, gravLat) via matched hip/ankle parallelogram shift
          // (HIP_ROLL + ANKLE_ROLL = 0 -> zero pelvis roll fighting!) + exact cos(theta) leg-length equalization,
          // while boot soles conform flush to curved deck sheer/camber (surfFwd, surfLat)!
          const comLat = dx * tch - dz * tsh;
          const vLat = st.comVelWorld[0] * tch - st.comVelWorld[2] * tsh;
          const errFwd = (comFwd - gravFwd * 0.92 * hP) + 0.34 * vFwd;
          const errLat = (comLat - gravLat * 0.94 * hP) + 0.30 * vLat;
          const pelvFwdTilt = Math.asin(ctrlClamp(st.R_w[1] * tsh + st.R_w[7] * tch, -0.85, 0.85));
          const pelvLatTilt = Math.asin(ctrlClamp(st.R_w[1] * tch - st.R_w[7] * tsh, -0.85, 0.85));
          const wideBase = Math.max(0.22, Math.min(0.32, 0.18 + ctrl.seaSwell * 0.65));
          // Exact lateral parallelogram shift: +shiftAng shifts pelvis LEFT (+X, uphill when gravLat > 0)
          // while keeping BOTH feet flat on deck and pelvis level!
          const shiftAng = ctrlClamp(gravLat * 0.95 - 2.6 * errLat, -0.28, 0.28);
          const hipRL = ctrlClamp(wideBase - shiftAng, 0.02, 0.62);
          const hipRR = ctrlClamp(wideBase + shiftAng, 0.02, 0.62);
          // Exact closed-form flat-sole sagittal kinematics (z_pelv = L_shin*shin + L_thigh*(shin - knee)):
          // Sitting the hips back (positive hip = knee - shin + pelvPitch) shifts pelvis & CoM cleanly backward
          // over flat-planted heels on bow-down swells WITHOUT ever popping heels off the deck into tiptoes!
          const zShiftAngle = ctrlClamp(gravFwd * 0.92 - 4.4 * errFwd, -0.36, 0.36);
          const kPitchAdd = ctrlClamp(-zShiftAngle * 0.50, 0, 0.22);
          const cosDiff = Math.cos(hipRL) - Math.cos(hipRR);
          const kBase = Math.max(0.18, Math.min(0.44, 0.18 + ctrl.seaSwell * 0.22 + Math.abs(gravLat) * 0.18 + Math.abs(surfLat) * 0.45 + kPitchAdd));
          const kL = ctrlClamp(kBase + Math.max(0, cosDiff) * 0.85 + surfLat * 1.40, 0.08, 0.62);
          const kR = ctrlClamp(kBase + Math.max(0, -cosDiff) * 0.85 - surfLat * 1.40, 0.08, 0.62);
          // Desired shin angle relative to vertical so z_pelv tracks gravFwd*hP; ankle adds surfFwd + tight ZMP bias!
          const shinL = ctrlClamp(zShiftAngle + 0.50 * kL, -0.28, 0.46);
          const shinR = ctrlClamp(zShiftAngle + 0.50 * kR, -0.28, 0.46);
          const ankBias = ctrlClamp(-2.6 * errFwd, -0.24, 0.24);
          const seaAnkL = ctrlClamp(shinL + surfFwd + ankBias, -0.56, 0.62);
          const seaAnkR = ctrlClamp(shinR + surfFwd + ankBias, -0.56, 0.62);
          // Pelvis leans slightly uphill along gravFwd; hip = (k - shin) + pelvPitch keeps pelvis upright over seated hips!
          const pelvPitchTarget = ctrlClamp(gravFwd * 0.50 - 0.85 * errFwd, -0.18, 0.24);
          const hipPelvFix = ctrlClamp(-1.20 * (pelvFwdTilt - pelvPitchTarget), -0.30, 0.32);
          const seaHipL = ctrlClamp((kL - shinL) + pelvPitchTarget + hipPelvFix, -0.14, 0.95);
          const seaHipR = ctrlClamp((kR - shinR) + pelvPitchTarget + hipPelvFix, -0.14, 0.95);
          const spineLean = ctrlClamp(gravFwd * 0.70 - 1.90 * errFwd, -0.32, 0.54);
          // LUMBAR/THORAX_ROLL axis is [0, 0, -1]: POSITIVE leans torso LEFT (+X, uphill when gravLat > 0)!
          const dSpineR = ctrlClamp(gravLat * 0.65 - 1.95 * errLat - 0.85 * pelvLatTilt, -0.38, 0.38);
          const armSwing = ctrlClamp(gravFwd * 1.6 - 4.2 * errFwd, -0.92, 1.45);
          const ankRollPush = ctrlClamp(-1.25 * errLat, -0.14, 0.14);
          ctrl.targetQ[BIPED_J.KNEE_L]        = kL;
          ctrl.targetQ[BIPED_J.KNEE_R]        = kR;
          ctrl.targetQ[BIPED_J.ANKLE_L_PITCH] = ctrlClamp(ctrl.targetQ[BIPED_J.ANKLE_L_PITCH] * 0.08 + seaAnkL * 0.92, -0.60, 0.64);
          ctrl.targetQ[BIPED_J.ANKLE_R_PITCH] = ctrlClamp(ctrl.targetQ[BIPED_J.ANKLE_R_PITCH] * 0.08 + seaAnkR * 0.92, -0.60, 0.64);
          ctrl.targetQ[BIPED_J.HIP_L_PITCH]   = ctrlClamp(ctrl.targetQ[BIPED_J.HIP_L_PITCH]   * 0.08 + seaHipL * 0.92, -0.15, 0.98);
          ctrl.targetQ[BIPED_J.HIP_R_PITCH]   = ctrlClamp(ctrl.targetQ[BIPED_J.HIP_R_PITCH]   * 0.08 + seaHipR * 0.92, -0.15, 0.98);
          ctrl.targetQ[BIPED_J.LUMBAR_PITCH]  = ctrlClamp(ctrl.targetQ[BIPED_J.LUMBAR_PITCH]  * 0.14 + spineLean * 0.55 * 0.86, -0.38, 0.58);
          ctrl.targetQ[BIPED_J.THORAX_PITCH]  = ctrlClamp(ctrl.targetQ[BIPED_J.THORAX_PITCH]  * 0.14 + spineLean * 0.45 * 0.86, -0.34, 0.52);
          ctrl.targetQ[BIPED_J.SHOULDER_L_PITCH] = ctrlClamp(ctrl.targetQ[BIPED_J.SHOULDER_L_PITCH] * 0.16 + armSwing * 0.84, -0.95, 1.48);
          ctrl.targetQ[BIPED_J.SHOULDER_R_PITCH] = ctrlClamp(ctrl.targetQ[BIPED_J.SHOULDER_R_PITCH] * 0.16 + armSwing * 0.84, -0.95, 1.48);
          ctrl.targetQ[BIPED_J.ANKLE_L_ROLL]  = ctrlClamp(-hipRL + ankRollPush + surfLat * 0.92, -0.44, 0.44);
          ctrl.targetQ[BIPED_J.ANKLE_R_ROLL]  = ctrlClamp(-hipRR - ankRollPush - surfLat * 0.92, -0.44, 0.44);
          ctrl.targetQ[BIPED_J.HIP_L_ROLL]    = hipRL;
          ctrl.targetQ[BIPED_J.HIP_R_ROLL]    = hipRR;
          ctrl.targetQ[BIPED_J.LUMBAR_ROLL]   = ctrlClamp(ctrl.targetQ[BIPED_J.LUMBAR_ROLL]   * 0.16 + dSpineR * 0.84, -0.38, 0.38);
          ctrl.targetQ[BIPED_J.THORAX_ROLL]   = ctrlClamp(ctrl.targetQ[BIPED_J.THORAX_ROLL]   * 0.16 + dSpineR * 0.84, -0.38, 0.38);
        }
      }
      // Closed-loop Vestibulo-Collic Reflex + Optokinetic Gaze: keep head horizon-level and looking where moving!
      const gazeH = Number.isFinite(input.gazeHeading)
        ? input.gazeHeading
        : (Number.isFinite(input.desiredHeading) ? input.desiredHeading : tickHeading);
      applyVestibularHeadGaze(ctrl, st, ugx, ugy, ugz, gazeH, input.gazePitch ?? 0);
    } else if (isRecovering) {
      // Closed-Loop Brainstem Righting Reflex + 116 -> 128 -> 128 -> 28 Neural Residual Policy
      const rStage = stepBipedRightingReflexQ(st, ctrl.rightingState, tickGroundY, sensedGravity, ctrl.getUpBaseQ);
      packBipedGetUpObservations(st, {
        groundY: tickGroundY,
        gravity: sensedGravity,
        stage: rStage,
      }, ctrl.getUpObs);
      evaluateBipedGetUpPolicy(ctrl.getUpObs, ctrl.getUpWeights, ctrl.getUpRawAct);
      for (let k = 0; k < GETUP_ACT_DIM; k++) {
        const aC = ctrlClamp(ctrl.getUpRawAct[k], -1.0, 1.0);
        ctrl.getUpFiltAct[k] = GETUP_ACT_ALPHA * aC + (1 - GETUP_ACT_ALPHA) * ctrl.getUpFiltAct[k];
      }
      mapGetUpActionToTargetQ(st, tickGroundY, ctrl.getUpBaseQ, rStage, ctrl.getUpFiltAct, ctrl.targetQ);
      ctrl.effCmdSpeed = 0;
      ctrl.filtAct.fill(0);
      // Seamless physical handoff to bipedal locomotion policy once risen solidly onto BOTH planted boots!
      const standY = st.model.standPelvisY;
      const pelvH = st.pos[1] - tickGroundY;
      const headH = st.headHeight - tickGroundY;
      const pelvUp = st.R_w[1] * ugx + st.R_w[4] * ugy + st.R_w[7] * ugz;
      const thUp = st.R_w[BIPED_BODY.THORAX * 9 + 1] * ugx + st.R_w[BIPED_BODY.THORAX * 9 + 4] * ugy + st.R_w[BIPED_BODY.THORAX * 9 + 7] * ugz;
      const comSpd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
      const vy = Math.abs(st.comVelWorld[1]);
      const fx = 0.5 * (st.footPosL[0] + st.footPosR[0]);
      const fz = 0.5 * (st.footPosL[2] + st.footPosR[2]);
      const gSlopeX = ugx / Math.max(0.25, ugy), gSlopeZ = ugz / Math.max(0.25, ugy);
      const waveTilt = Math.hypot(gSlopeX, gSlopeZ);
      const cD = Math.hypot(st.comWorld[0] - (fx + gSlopeX * pelvH * 0.72), st.comWorld[2] - (fz + gSlopeZ * pelvH * 0.72));
      const mg = st.model.totalMass * WORLD_GRAVITY_MPS2;
      const kneeM = 0.5 * (st.q[BIPED_J.KNEE_L] + st.q[BIPED_J.KNEE_R]);
      if (pelvH > standY * 0.88 && pelvH < standY * 1.14 && headH > standY * 1.56 && pelvUp > 0.92 && thUp > 0.90 && kneeM < 0.40
        && cD < (0.075 + waveTilt * 0.35) && comSpd < (0.20 + waveTilt * 0.9) && vy < 0.20
        && st.footContactL && st.footContactR && st.footForceL > mg * 0.26 && st.footForceR > mg * 0.26) {
        ctrl.getUpStoodStreak++;
        if (ctrl.getUpStoodStreak >= 7) {
          st.fallen = false;
          st.fallTime = 0;
          ctrl.getUpActive = false;
          ctrl.getUpStoodStreak = 0;
          ctrl.postStandCalmTimer = 1.5;
          ctrl.filtAct.fill(0);
        }
      } else {
        ctrl.getUpStoodStreak = 0;
      }
    }
    const freq = bipedGaitFrequencyHz(effSpd);
    st.gaitPhase = (st.gaitPhase + freq * 2 * Math.PI * BIPED_CONTROL_DT) % (Math.PI * 2);

    const activeTargetQ = (!passive && (!st.fallen || isRecovering)) ? ctrl.targetQ : null;
    // Shared 4 x 200 Hz fixed-step ABA block + 20 ms contact impulse aggregation + per-tick updateBipedKinematics!
    stepBipedTorqueControl(st, activeTargetQ, subEnv, BIPED_CONTROL_DT);

    // Step the coupled 44-DOF dexterous hand & finger tendon physics module (open flat palms during floor push-up / Downward Dog!)
    const spdNow = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
    const floorPalmBrace = isRecovering && getUpStg >= 3 && getUpStg <= 7;
    stepHandsTorque(ctrl.hands, {
      speed: spdNow,
      fallen: st.fallen,
      passive,
      payloadMassL: st.payloadMassL,
      payloadMassR: st.payloadMassR,
      presetL: input.handPresetL ?? ctrl.handPresetL ?? (floorPalmBrace ? 'open_palm' : null),
      presetR: input.handPresetR ?? ctrl.handPresetR ?? (floorPalmBrace ? 'open_palm' : null),
      wristAccelL: st.qdd[BIPED_J.WRIST_L_PITCH] * 0.02 + st.qd[BIPED_J.SHOULDER_L_PITCH],
      wristAccelR: st.qdd[BIPED_J.WRIST_R_PITCH] * 0.02 + st.qd[BIPED_J.SHOULDER_R_PITCH],
    }, BIPED_CONTROL_DT);
  }
  return ctrl;
}

/**
 * Extract world-space physical 3-DOF skull eye position & up/forward basis for true 1st-person robotics camera.
 */
export function getBipedHeadEyeWorld(ctrl, out = { x: 0, y: 0, z: 0, upX: 0, upY: 1, upZ: 0, fwdX: 0, fwdY: 0, fwdZ: 1 }) {
  const st = ctrl.state;
  const m = ctrl.model;
  const ro = BIPED_BODY.HEAD * 9, po = BIPED_BODY.HEAD * 3;
  const R = st.R_w, P = st.p_w;
  const ey = m.neckLen + 0.055, ez = 0.075;
  out.x = P[po + 0] + R[ro + 1] * ey + R[ro + 2] * ez;
  out.y = P[po + 1] + R[ro + 4] * ey + R[ro + 5] * ez;
  out.z = P[po + 2] + R[ro + 7] * ey + R[ro + 8] * ez;
  out.upX = R[ro + 1]; out.upY = R[ro + 4]; out.upZ = R[ro + 7];
  out.fwdX = R[ro + 2]; out.fwdY = R[ro + 5]; out.fwdZ = R[ro + 8];
  return out;
}

/**
 * Pack the live 91-DOF humanoid state (47-DOF Featherstone body + 44-DOF dexterous hands) into the
 * compact 103-float actor-local payload consumed by `CREW_SOLVE_OP.torquePose` (13 Op entries in
 * js/wgsl/crew-solve.js) and exact JS parity `applyBipedTorquePose` (js/crew-physics.js).
 *
 * Layout (103 floats after opcode = 104 floats = 13 Ops):
 *   0..41:   14 anatomical 3D keypoints (pelvis, lumbar, thorax, head, shL, elbL, handL, shR, elbR, handR, kneeL, footL, kneeR, footR)
 *   42..45:  qPelvis (actor-local unit quaternion)
 *   46..49:  qFootL  (actor-local unit quaternion)
 *   50..53:  qFootR  (actor-local unit quaternion)
 *   54:      flags   (bit 0: contactL, bit 1: contactR, bit 2: fallen)
 *   55..58:  qHead   (actor-local 3-DOF skull unit quaternion)
 *   59..60:  toePitchL, toePitchR (metatarsal ball-of-foot toe-break angles)
 *   61..64:  qHandL  (actor-local exact 3D Featherstone left hand unit quaternion — matches palms/dorsums/wrists 1:1!)
 *   65..68:  qHandR  (actor-local exact 3D Featherstone right hand unit quaternion — matches palms/dorsums/wrists 1:1!)
 *   69..70:  lumbarYaw, thoraxYaw (contrapposto spinal twist distribution)
 *   71..78:  Left 22-DOF hand summary [thumbOpp, thumbCurl, idxCurl, midCurl, ringCurl, pnkCurl, splay, palmArch]
 *   79..86:  Right 22-DOF hand summary [thumbOpp, thumbCurl, idxCurl, midCurl, ringCurl, pnkCurl, splay, palmArch]
 *   87..90:  qUpperArmL (actor-local exact 3D Featherstone left humerus quaternion — zero T-pose holonomy twist!)
 *   91..94:  qUpperArmR (actor-local exact 3D Featherstone right humerus quaternion — zero T-pose holonomy twist!)
 *   95..98:  qThighL    (actor-local exact 3D Featherstone left femur quaternion — exact hip yaw & knee hinge!)
 *   99..102: qThighR    (actor-local exact 3D Featherstone right femur quaternion — exact hip yaw & knee hinge!)
 */
export function packBipedTorquePosePayload(ctrl, actorOrigin, actorYaw, scale = [1, 1, 1]) {
  const st = ctrl.state;
  const m = ctrl.model;
  const R = st.R_w, P = st.p_w;
  const out = ctrl.opPayload;

  const ox = actorOrigin[0], oy = actorOrigin[1], oz = actorOrigin[2];
  const c = Math.cos(actorYaw), s = Math.sin(actorYaw);
  const invSx = 1 / (scale[0] || 1), invSy = 1 / (scale[1] || 1), invSz = 1 / (scale[2] || 1);

  const writePt = (slot, wx, wy, wz) => {
    const dx = wx - ox, dy = wy - oy, dz = wz - oz;
    out[slot + 0] = (c * dx - s * dz) * invSx;
    out[slot + 1] = dy * invSy;
    out[slot + 2] = (s * dx + c * dz) * invSz;
  };
  const bodyLocalPt = (bi, lx, ly, lz, slot) => {
    const ro = bi * 9, po = bi * 3;
    const wx = P[po + 0] + R[ro + 0] * lx + R[ro + 1] * ly + R[ro + 2] * lz;
    const wy = P[po + 1] + R[ro + 3] * lx + R[ro + 4] * ly + R[ro + 5] * lz;
    const wz = P[po + 2] + R[ro + 6] * lx + R[ro + 7] * ly + R[ro + 8] * lz;
    writePt(slot, wx, wy, wz);
  };

  // 14 anatomical keypoints directly from 47-DOF Featherstone ABA rigid bodies
  bodyLocalPt(BIPED_BODY.PELVIS, 0, 0, 0, 0);                              // 0: pelvis
  bodyLocalPt(BIPED_BODY.LUMBAR, 0, m.lumbarLen * 0.95, 0, 3);             // 1: lumbar (L1-L5 top)
  bodyLocalPt(BIPED_BODY.THORAX, 0, m.thoraxLen * 0.92, 0.0, 6);           // 2: thorax (T1-T12 top)
  bodyLocalPt(BIPED_BODY.HEAD, 0, m.neckLen + 0.05, 0.01, 9);              // 3: head crown
  bodyLocalPt(BIPED_BODY.UPPERARM_L, 0, 0, 0, 12);                         // 4: shoulder L (post-clavicle!)
  bodyLocalPt(BIPED_BODY.ELBOW_L, 0, 0, 0, 15);                            // 5: elbow L
  bodyLocalPt(BIPED_BODY.HAND_L, 0, 0, 0, 18);                             // 6: wrist L
  bodyLocalPt(BIPED_BODY.UPPERARM_R, 0, 0, 0, 21);                         // 7: shoulder R (post-clavicle!)
  bodyLocalPt(BIPED_BODY.ELBOW_R, 0, 0, 0, 24);                            // 8: elbow R
  bodyLocalPt(BIPED_BODY.HAND_R, 0, 0, 0, 27);                             // 9: wrist R
  bodyLocalPt(BIPED_BODY.SHIN_L, 0, 0, 0, 30);                             // 10: knee L
  bodyLocalPt(BIPED_BODY.FOOT_L, 0, 0, 0, 33);                             // 11: ankle L
  bodyLocalPt(BIPED_BODY.SHIN_R, 0, 0, 0, 36);                             // 12: knee R
  bodyLocalPt(BIPED_BODY.FOOT_R, 0, 0, 0, 39);                             // 13: ankle R

  // Actor-local unit quaternions = qY(-actorYaw) * qWorld
  const hy = -actorYaw * 0.5;
  ctrl._qInvY[0] = 0; ctrl._qInvY[1] = Math.sin(hy); ctrl._qInvY[2] = 0; ctrl._qInvY[3] = Math.cos(hy);
  qMul(ctrl._qInvY, st.quat, out, 42);
  mat3ToQuat(R, BIPED_BODY.FOOT_L * 9, ctrl._qFootL, 0);
  qMul(ctrl._qInvY, ctrl._qFootL, out, 46);
  mat3ToQuat(R, BIPED_BODY.FOOT_R * 9, ctrl._qFootR, 0);
  qMul(ctrl._qInvY, ctrl._qFootR, out, 50);

  out[54] = (st.footContactL ? 1 : 0) | (st.footContactR ? 2 : 0) | (st.fallen ? 4 : 0);

  mat3ToQuat(R, BIPED_BODY.HEAD * 9, ctrl._qHead, 0);
  qMul(ctrl._qInvY, ctrl._qHead, out, 55);

  // Exact 3D Featherstone hand orientations (matches palmar/dorsal physics & wrist extension 1:1 with ZERO Euler drift!)
  out[59] = st.q[BIPED_J.TOE_L_PITCH];
  out[60] = st.q[BIPED_J.TOE_R_PITCH];
  mat3ToQuat(R, BIPED_BODY.HAND_L * 9, ctrl._qHandL, 0);
  qMul(ctrl._qInvY, ctrl._qHandL, out, 61);
  mat3ToQuat(R, BIPED_BODY.HAND_R * 9, ctrl._qHandR, 0);
  qMul(ctrl._qInvY, ctrl._qHandR, out, 65);
  out[69] = st.q[BIPED_J.LUMBAR_YAW];
  out[70] = st.q[BIPED_J.THORAX_YAW];

  // 44-DOF dexterous hands (8 summary channels per side driving all 30 rendered finger/thumb/metacarpal bones!)
  packHandSummary(ctrl.hands.left, out, 71);
  packHandSummary(ctrl.hands.right, out, 79);

  // Exact 3D Featherstone humerus & femur orientations (eliminates T-pose parallel-transport holonomy on all 4 limbs!)
  mat3ToQuat(R, BIPED_BODY.UPPERARM_L * 9, ctrl._qUpArmL, 0);
  qMul(ctrl._qInvY, ctrl._qUpArmL, out, 87);
  mat3ToQuat(R, BIPED_BODY.UPPERARM_R * 9, ctrl._qUpArmR, 0);
  qMul(ctrl._qInvY, ctrl._qUpArmR, out, 91);
  mat3ToQuat(R, BIPED_BODY.THIGH_L * 9, ctrl._qThighL, 0);
  qMul(ctrl._qInvY, ctrl._qThighL, out, 95);
  mat3ToQuat(R, BIPED_BODY.THIGH_R * 9, ctrl._qThighR, 0);
  qMul(ctrl._qInvY, ctrl._qThighR, out, 99);
  return out;
}

/**
 * Create zero-allocation ground-surface and solid-obstacle samplers for ashore Featherstone torque physics
 * directly from Waterworld's live `ashoreGround(x, z, footY)` and `ashoreOpen(x, z, footY)` callbacks.
 */
export function createAshoreTorqueSamplers(ground, open) {
  const surf = { y: 0, nx: 0, ny: 1, nz: 0, mu: COBBLE_FRICTION };
  const obsOut = { nx: 0, ny: 0, nz: 0, pen: 0, mu: 0.48 };
  const DIRS = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
  ];
  const sampleSurface = (wx, wz) => {
    const c = ground ? ground(wx, wz) : 0;
    const cy = Number.isFinite(c) ? c : 0;
    if (!ground) {
      surf.y = 0; surf.nx = 0; surf.ny = 1; surf.nz = 0; surf.mu = COBBLE_FRICTION;
      return surf;
    }
    const h = 0.14;
    const safeH = (px, pz) => {
      const v = ground(px, pz);
      return (Number.isFinite(v) && Math.abs(v - cy) <= 0.35) ? v : cy;
    };
    const sx = (safeH(wx + h, wz) - safeH(wx - h, wz)) / (2 * h);
    const sz = (safeH(wx, wz + h) - safeH(wx, wz - h)) / (2 * h);
    const nLen = Math.hypot(sx, 1, sz) || 1;
    surf.y = cy;
    surf.nx = -sx / nLen;
    surf.ny = 1 / nLen;
    surf.nz = -sz / nLen;
    surf.mu = COBBLE_FRICTION;
    return surf;
  };
  const sampleObstacle = (wx, wy, wz, radius) => {
    if (!open) return null;
    if (open(wx, wz, wy)) return null;
    for (const dist of [0.12, 0.28, 0.52, 0.85]) {
      let sx = 0, sz = 0, hits = 0;
      for (let i = 0; i < DIRS.length; i++) {
        const dx = DIRS[i][0], dz = DIRS[i][1];
        if (open(wx + dx * dist, wz + dz * dist, wy)) {
          sx += dx; sz += dz; hits++;
        }
      }
      if (hits > 0) {
        const n = Math.hypot(sx, sz) || 1;
        obsOut.nx = sx / n;
        obsOut.ny = 0;
        obsOut.nz = sz / n;
        obsOut.pen = Math.min(0.25, dist * 0.55 + radius * 0.35);
        obsOut.mu = 0.45;
        return obsOut;
      }
    }
    return null;
  };
  return { sampleSurface, sampleObstacle };
}

/**
 * Create zero-allocation curved oak deck & mast/bulwark obstacle samplers in hull-meter space
 * for live shipboard Featherstone torque physics (player & deck crew).
 */
export function createDeckTorqueSamplers(boat, { modelDeck, modelDeckWidth, vesselHull, vesselVerticalScale, masts = [], wetDeck = 0 }) {
  const surf = { y: 0, nx: 0, ny: 1, nz: 0, mu: DECK_FRICTION_DRY };
  const obsOut = { nx: 0, ny: 0, nz: 0, pen: 0, mu: 0.45 };
  const scaleX = Math.max(0.25, (boat.beam || 3.6) / 3.6);
  const scaleZ = Math.max(0.5, (boat.length || 12) / 12);
  const vScale = vesselVerticalScale(boat);
  const [zMin, zMax] = vesselHull(boat).bounds;
  const mu = DECK_FRICTION_DRY * (1 - wetDeck) + DECK_FRICTION_WET * wetDeck;

  const deckAtM = (hx, hz) => modelDeck(boat, hz / scaleZ, hx / scaleX) * vScale;
  const sampleSurface = (hx, hz) => {
    const cy = deckAtM(hx, hz);
    const h = 0.14;
    const safeD = (px, pz) => {
      const v = deckAtM(px, pz);
      return (Number.isFinite(v) && Math.abs(v - cy) <= 0.35) ? v : cy;
    };
    const sx = (safeD(hx + h, hz) - safeD(hx - h, hz)) / (2 * h);
    const sz = (safeD(hx, hz + h) - safeD(hx, hz - h)) / (2 * h);
    const nLen = Math.hypot(sx, 1, sz) || 1;
    surf.y = cy;
    surf.nx = -sx / nLen;
    surf.ny = 1 / nLen;
    surf.nz = -sz / nLen;
    surf.mu = mu;
    return surf;
  };
  const sampleObstacle = (hx, _hy, hz, radius) => {
    const minZM = (zMin + 0.42) * scaleZ + radius * 0.4;
    const maxZM = (zMax - 0.18) * scaleZ - radius * 0.4;
    if (hz < minZM) { obsOut.nx = 0; obsOut.ny = 0; obsOut.nz = 1; obsOut.pen = minZM - hz; return obsOut; }
    if (hz > maxZM) { obsOut.nx = 0; obsOut.ny = 0; obsOut.nz = -1; obsOut.pen = hz - maxZM; return obsOut; }
    const maxHalfXM = Math.max(0.35, modelDeckWidth(boat, hz / scaleZ) * scaleX - radius * 0.4);
    if (hx > maxHalfXM) { obsOut.nx = -1; obsOut.ny = 0; obsOut.nz = 0; obsOut.pen = hx - maxHalfXM; return obsOut; }
    if (hx < -maxHalfXM) { obsOut.nx = 1; obsOut.ny = 0; obsOut.nz = 0; obsOut.pen = -maxHalfXM - hx; return obsOut; }
    // Physical quarterdeck / poop / forecastle break breastwork & bulkhead walls: stop crew & player from stepping
    // down off vertical >0.42 m cliffs OR walking/swaying into upward >0.42 m vertical deck bulkheads!
    const deckHere = deckAtM(hx, hz);
    if (_hy >= deckHere - 0.18) {
      const margin = 0.14 + radius;
      if (Math.abs(deckAtM(hx, hz - margin) - deckHere) > 0.42) {
        let lo = 0, hi = margin;
        for (let bi = 0; bi < 4; bi++) {
          const mid = 0.5 * (lo + hi);
          if (Math.abs(deckAtM(hx, hz - mid) - deckHere) > 0.42) hi = mid; else lo = mid;
        }
        obsOut.nx = 0; obsOut.ny = 0; obsOut.nz = 1; obsOut.pen = Math.max(0.005, margin - hi); return obsOut;
      }
      if (Math.abs(deckAtM(hx, hz + margin) - deckHere) > 0.42) {
        let lo = 0, hi = margin;
        for (let bi = 0; bi < 4; bi++) {
          const mid = 0.5 * (lo + hi);
          if (Math.abs(deckAtM(hx, hz + mid) - deckHere) > 0.42) hi = mid; else lo = mid;
        }
        obsOut.nx = 0; obsOut.ny = 0; obsOut.nz = -1; obsOut.pen = Math.max(0.005, margin - hi); return obsOut;
      }
    }
    for (let mi = 0; mi < masts.length; mi++) {
      const mast = masts[mi];
      const mzM = mast.z * scaleZ;
      const clearM = ((mast.radius ?? mast.r ?? 0.14) * scaleX) + radius + 0.08;
      const dx = hx, dz = hz - mzM, d = Math.hypot(dx, dz);
      if (d < clearM) {
        obsOut.nx = d > 1e-4 ? dx / d : 1;
        obsOut.ny = 0;
        obsOut.nz = d > 1e-4 ? dz / d : 0;
        obsOut.pen = clearM - d;
        return obsOut;
      }
    }
    return null;
  };
  return { sampleSurface, sampleObstacle };
}
