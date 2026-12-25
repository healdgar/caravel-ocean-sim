// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Closed-loop physical locomotion & 206-bone trained neural motor policy controller for the
// First-Person player character both aboard ship (rolling/pitching deck + crow's nest + cannon
// blasts) and ashore (walking/sprinting/jumping/hill-slopes).
//
// Architecture: player WASD/QE inputs issue desired velocity commands (cmdVx, cmdVz); real
// Waterworld gravity, non-inertial ship acceleration (computeShipInertialAcceleration), deck
// friction, acoustic cannon blasts (computeAcousticBlastImpulse), and the trained 206-bone
// neural motor policy (evaluateHumanMotorPolicy + HUMAN_MOTOR_WEIGHTS) physically solve
// momentum, footing, CoM sway, knee crouch, and vestibulo-ocular horizon stabilization.

import { vesselHull, modelDeck, modelDeckWidth, vesselVerticalScale } from './hull.js';
import { VICTORY_MASTS } from './models/victory.js';
import { PROCEDURAL_DESIGNS } from './models/procedural.js';
import { RIG_MASTS } from './rigging.js';
import { helmDesignStation, deckCameraDesignPosition, boatSpring } from './boat.js';
import {
  WORLD_GRAVITY_MPS2,
  DECK_FRICTION_DRY,
  DECK_FRICTION_WET,
  computeShipInertialAcceleration,
  hullVecToActorLocal,
  computeAcousticBlastImpulse,
} from './world-physics-core.js';
import {
  resetBipedTorqueController,
  initDeckTorqueStance,
  stepBipedTorqueController,
  getBipedHeadEyeWorld,
  createDeckTorqueSamplers,
} from './biped-torque-controller.js';
import {
  createMusculoController,
  resetMusculoController,
  stepMusculoController,
  getMusculoHeadEyeWorld,
  getGlobalMusculoRuntime,
} from './human-musculo-controller.js';
import { BIPED_BODY } from './biped-torque-sim.js';

const fpClamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const fpWrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export const PLAYER_FP_VESTIBULO_GAIN = 0.62;
export const PLAYER_FP_MAX_DECK_ROLL_RAD = 0.34;
export const PLAYER_FP_MAX_ASHORE_ROLL_RAD = 0.078; // ~4.5 deg subtle visceral tilt

export function createPlayerDeckPhysics() {
  return {
    vx: 0,
    vz: 0,
    speed: 0,
    stridePhase: 0,
    walkWeight: 0,
    comX: 0,
    comZ: 0,
    comVelX: 0,
    comVelZ: 0,
    comDropY: 0,
    trunkPitch: 0,
    trunkRoll: 0,
    trunkPitchVel: 0,
    trunkRollVel: 0,
    blastFlinchY: 0,
    blastRoll: 0,
    camRollRad: 0,
    prevViewYaw: NaN,
    turnRate: 0,
    prevGunFires: 0,
    prevRates: null,
    exertion: 0.14,
    lastInertial: null,
    eyeOffsetHull: [0, 0, 0],
    torqueCtrl: createMusculoController({ sex: 'male', allowDeck: true }),
    torquePlaced: false,
    _placedBoatId: null,
    _torqueBlastForce: [0, 0, 0],
    _torqueBlastTimer: 0,
    _eyeScratch: { x: 0, y: 0, z: 0, upX: 0, upY: 1, upZ: 0, fwdX: 0, fwdY: 0, fwdZ: 1 },
  };
}

export function resetPlayerDeckPhysics(st) {
  if (!st) return st;
  st.vx = 0; st.vz = 0; st.speed = 0;
  st.stridePhase = 0; st.walkWeight = 0;
  st.comX = 0; st.comZ = 0; st.comVelX = 0; st.comVelZ = 0; st.comDropY = 0;
  st.trunkPitch = 0; st.trunkRoll = 0; st.trunkPitchVel = 0; st.trunkRollVel = 0;
  st.blastFlinchY = 0; st.blastRoll = 0;
  st.camRollRad = 0;
  st.prevViewYaw = NaN; st.turnRate = 0;
  st.prevGunFires = 0; st.prevRates = null;
  st.exertion = 0.14;
  st.lastInertial = null;
  st.eyeOffsetHull[0] = 0; st.eyeOffsetHull[1] = 0; st.eyeOffsetHull[2] = 0;
  st.torquePlaced = false;
  st._placedBoatId = null;
  if (st._torqueBlastForce) { st._torqueBlastForce[0] = 0; st._torqueBlastForce[1] = 0; st._torqueBlastForce[2] = 0; }
  st._torqueBlastTimer = 0;
  if (st.torqueCtrl) {
    st.torqueCtrl.passive = false;
    if (st.torqueCtrl.isMusculo) {
      resetMusculoController(st.torqueCtrl, { x: 0, z: 0, yaw: Math.PI, groundY: 0 });
    } else {
      resetBipedTorqueController(st.torqueCtrl, { x: 0, z: 0, yaw: Math.PI, groundY: 0 });
    }
  }
  return st;
}

/**
 * Computes the exact hull-local camera roll angle (rad) that aligns camera-up with world vertical
 * before `boatRotate(..., boat.heading, boat.pitch, boat.roll)` is applied in writeFrame().
 */
export function computeDeckHorizonLevelRoll(boat, viewYaw) {
  const roll = boat?.roll || 0;
  const pitch = boat?.pitch || 0;
  const sr = Math.sin(roll), cr = Math.cos(roll);
  const sp = Math.sin(pitch), cp = Math.cos(pitch);
  // World-up (0, 1, 0) expressed in hull-local coordinates (exact transpose of boatRotate Y-row):
  //   y_world = x * sr * cp + y * cr * cp - z * sp
  const upX = sr * cp;
  const upY = cr * cp;
  const upZ = -sp;
  // Project world-up onto camera right vector R_h = (cos(viewYaw), 0, sin(viewYaw)).
  const ur = Math.cos(viewYaw || 0) * upX + Math.sin(viewYaw || 0) * upZ;
  return -Math.atan2(ur, Math.max(0.25, upY));
}

function shipMastsFor(boat) {
  const modelId = boat?.modelId ?? 'nina';
  if (modelId === 'victory') return VICTORY_MASTS;
  if (Object.hasOwn(PROCEDURAL_DESIGNS, modelId)) return PROCEDURAL_DESIGNS[modelId]?.masts ?? [];
  return RIG_MASTS;
}

/**
 * Advances first-person player physical body + 206-bone neural motor policy aboard a live rolling ship.
 * Player inputs express desired walking direction; real ship inertial gravity, deck friction, cannon
 * blast shockwaves, masts/bulwarks, and the trained neural motor policy solve actual motion, eye sway,
 * knee crouch, and vestibulo-ocular horizon stabilization.
 */
export function stepPlayerDeckPhysics(st, boat, input = {}, rawDt = 1 / 60) {
  if (!st || !boat) return st;
  const dt = fpClamp(Number.isFinite(rawDt) ? rawDt : 1 / 60, 0, 0.06);
  const viewYaw = Number.isFinite(input.viewYaw) ? input.viewYaw : 0;
  const fwdRaw = fpClamp(Number(input.fwd) || 0, -1, 1);
  const strRaw = fpClamp(Number(input.str) || 0, -1, 1);
  const sprint = Boolean(input.sprint);
  const wetDeck = fpClamp(Number(input.wetDeck) || 0, 0, 1);
  const inCrowsNest = boat.viewStation === 'crows-nest';

  const { side, baseX, baseZ, helmX, helmZ } = helmDesignStation(boat);
  const scaleX = Math.max(0.25, (boat.beam || 3.6) / 3.6);
  const scaleZ = Math.max(0.5, (boat.length || 12) / 12);
  let walkX = boat.deckWalkX || 0;
  let walkZ = boat.deckWalkZ || 0;
  const atHelmIdle = Math.hypot(walkX, walkZ) <= 1e-4 && Math.hypot(fwdRaw, strRaw) <= 1e-4;
  const anchorPos = atHelmIdle ? deckCameraDesignPosition(boat) : null;
  let curX = anchorPos ? anchorPos.x : (baseX + walkX);
  let curZ = anchorPos ? anchorPos.z : (baseZ + walkZ);
  const rx = curX * scaleX;
  const rz = curZ * scaleZ;
  const ry = modelDeck(boat, curZ, curX) * vesselVerticalScale(boat);

  // 1. Exact non-inertial hull-frame gravity & angular/heave accelerations at the player's deck station.
  if (!st.prevRates) {
    st.prevRates = {
      rollRate: boat.rollVelocity ?? 0,
      pitchRate: boat.pitchVelocity ?? 0,
      heaveVel: boat.heaveVelocity ?? 0,
      leewayVel: boat.leewayVelocity ?? 0,
      rollAccel: 0, pitchAccel: 0, heaveAccel: 0, swayAccel: 0, surgeAccel: 0,
    };
  }
  const inertial = computeShipInertialAcceleration(boat, [rx, ry, rz], st.prevRates, dt > 1e-5 ? dt : 1 / 60);
  st.lastInertial = inertial;

  // Player facing yaw in actor space (+Z actor = camera forward (sin(viewYaw), -cos(viewYaw))).
  const cy = Math.cos(viewYaw), sy = Math.sin(viewYaw);
  const actorYaw = Math.atan2(sy, -cy);
  if (Number.isFinite(st.prevViewYaw) && dt > 1e-5) {
    const instTurn = fpWrapAngle(viewYaw - st.prevViewYaw) / dt;
    st.turnRate += (fpClamp(instTurn, -6, 6) - st.turnRate) * (1 - Math.exp(-dt * 12));
  } else {
    st.turnRate = 0;
  }
  st.prevViewYaw = viewYaw;

  // 2. Acoustic cannon-blast shockwave coupling (matches js/crew-physics.js exactly).
  if (boat.gunnery?.guns && dt > 1e-6) {
    let fireCount = 0;
    for (let gi = 0; gi < boat.gunnery.guns.length; gi++) {
      const g = boat.gunnery.guns[gi];
      if ((g.recoil ?? 0) > 0.72 && (g.recoilVelocity ?? 0) > 0.2) fireCount++;
    }
    if (fireCount > (st.prevGunFires ?? 0)) {
      for (let gi = 0; gi < boat.gunnery.guns.length; gi++) {
        const g = boat.gunnery.guns[gi];
        if (!((g.recoil ?? 0) > 0.72 && (g.recoilVelocity ?? 0) > 0.2)) continue;
        const gPos = g.muzzleLocal ?? g.position ?? null;
        if (!gPos) continue;
        const dist = Math.hypot(rx - gPos[0], rz - gPos[2]);
        if (dist > 0.25 && dist < 5.5) {
          const blast = computeAcousticBlastImpulse(gPos, [rx, ry + 1.05, rz], 1.8, 0.56);
          const impA = hullVecToActorLocal(blast.impulse, actorYaw);
          st.vx = fpClamp(st.vx + blast.impulse[0] / 82, -3.5, 3.5);
          st.vz = fpClamp(st.vz + blast.impulse[2] / 82, -3.5, 3.5);
          st.comVelX = fpClamp(st.comVelX + impA[0] / 76, -1.2, 1.2);
          st.comVelZ = fpClamp(st.comVelZ + impA[2] / 76, -1.2, 1.2);
          st.trunkRollVel = fpClamp(st.trunkRollVel - impA[0] * 0.032, -3.2, 3.2);
          st.trunkPitchVel = fpClamp(st.trunkPitchVel + impA[2] * 0.032, -3.2, 3.2);
          st.blastFlinchY = Math.min(0.11, st.blastFlinchY + Math.hypot(impA[0], impA[2]) * 0.0045);
          st.blastRoll = fpClamp(st.blastRoll + impA[0] * 0.0028, -0.065, 0.065);
          st.exertion = fpClamp(st.exertion + 0.35, 0, 1.6);
          if (st._torqueBlastForce) {
            st._torqueBlastForce[0] = fpClamp(blast.impulse[0] * 8.0, -520, 520);
            st._torqueBlastForce[1] = fpClamp(blast.impulse[1] * 4.0, -240, 240);
            st._torqueBlastForce[2] = fpClamp(blast.impulse[2] * 8.0, -520, 520);
            st._torqueBlastTimer = 0.14;
          }
        }
      }
    }
    st.prevGunFires = fireCount;
  }

  // 2b. Full 29-DOF Floating-Base Featherstone Zero-Clip Torque Physics on the Rolling Ship Deck!
  if (!inCrowsNest && st.torqueCtrl && dt > 1e-6) {
    const tc = st.torqueCtrl;
    const masts = shipMastsFor(boat);
    const samplers = createDeckTorqueSamplers(boat, { modelDeck, modelDeckWidth, vesselHull, vesselVerticalScale, masts, wetDeck });
    const vScale = vesselVerticalScale(boat);
    const curDeckY = modelDeck(boat, curZ, curX) * vScale;
    const boatChanged = st._placedBoatId !== (boat.modelId ?? 'nina');
    if (!st.torquePlaced || boatChanged || (!tc.getUpActive && Math.hypot(tc.state.pos[0] - rx, tc.state.pos[2] - rz) > 2.8)) {
      let placeX = rx, placeZ = rz;
      let initSurf = samplers.sampleSurface(placeX, placeZ);
      let initGy = Number.isFinite(initSurf?.y) ? initSurf.y : curDeckY;
      // Nudge spawn cleanly clear of quarterdeck/forecastle break railings, bulwarks, or masts so the captain never spawns under obstacle pushback.
      for (let oi = 0; oi < 3; oi++) {
        const obs0 = samplers.sampleObstacle(placeX, initGy + 0.9, placeZ, 0.34);
        if (!obs0 || obs0.pen <= 0) break;
        placeX += obs0.nx * (obs0.pen + 0.08);
        placeZ += obs0.nz * (obs0.pen + 0.08);
        initSurf = samplers.sampleSurface(placeX, placeZ);
        initGy = Number.isFinite(initSurf?.y) ? initSurf.y : curDeckY;
      }
      if (tc.isMusculo) {
        resetMusculoController(tc, { x: placeX, z: placeZ, yaw: actorYaw, groundY: initGy, surface: initSurf, gravity: inertial.gEffHull, seaSwell: 0.20 });
      } else {
        initDeckTorqueStance(tc, { x: placeX, z: placeZ, yaw: actorYaw, groundY: initGy, surface: initSurf, gravity: inertial.gEffHull, seaSwell: 0.20 });
      }
      st.torquePlaced = true;
      st._placedBoatId = boat.modelId ?? 'nina';
    }
    const mag = Math.hypot(fwdRaw, strRaw);
    const fwd = mag > 1 ? fwdRaw / mag : fwdRaw;
    const str = mag > 1 ? strRaw / mag : strRaw;
    const useMuscSpeed = Boolean(tc.isMusculo && tc.ready);
    const baseMaxSpeed = useMuscSpeed
      ? Math.max(1.25, Math.min(1.55, (boat.length || 20) * 0.075))
      : Math.max(2.3, Math.min(3.8, (boat.length || 20) * 0.12));
    const speedMps = useMuscSpeed ? (sprint ? 2.60 : baseMaxSpeed) : baseMaxSpeed * (sprint ? 1.45 : 1.0);
    const wantVx = (fwd * sy + str * cy) * speedMps;
    const wantVz = (-fwd * cy + str * sy) * speedMps;
    const wantSpd = Math.hypot(wantVx, wantVz);
    const desiredHeading = wantSpd > 0.08 ? Math.atan2(wantVx, wantVz) : actorYaw;
    let extForce = null;
    if ((st._torqueBlastTimer ?? 0) > 0) {
      st._torqueBlastTimer = Math.max(0, st._torqueBlastTimer - dt);
      extForce = st._torqueBlastForce;
    }
    const nearHelm = wantSpd < 0.12 && Math.hypot(curX - helmX, curZ - helmZ) < 1.15 && Math.abs(boat.rudder ?? 0) > 0.04;
    const heavyDeckMotion = Math.abs(boat.roll ?? 0) > 0.18 || (st._torqueBlastTimer ?? 0) > 0;
    const stepInput = {
      cmdSpeed: wantSpd,
      desiredHeading,
      gazeHeading: wantSpd > 0.08 ? desiredHeading : actorYaw,
      gazePitch: Number.isFinite(input.viewPitch) ? input.viewPitch : 0,
      gravity: inertial.gEffHull,
      seaSwell: 0.20,
      sampleSurface: samplers.sampleSurface,
      sampleObstacle: samplers.sampleObstacle,
      externalForcePelvis: extForce,
      ...(nearHelm ? { tillerHelm: Math.max(-1, Math.min(1, Number(boat.rudder) || 0)) } : {}),
      ...(heavyDeckMotion && wantSpd < 0.16 ? { braceMode: 1 } : {}),
      ...(input.activeEmote ? { activeEmote: input.activeEmote } : {}),
      ...(input.actor ? { actor: input.actor } : {}),
      ...(input.biometrics !== undefined ? { biometrics: input.biometrics } : {}),
      ...(input.outfitId !== undefined ? { outfitId: input.outfitId } : {}),
    };
    if (tc.isMusculo) {
      const rtDeck = getGlobalMusculoRuntime();
      if (rtDeck?.setActorSensors && tc.slot >= 0) {
        rtDeck.setActorSensors(tc.slot, {
          visHazard: (st._torqueBlastTimer ?? 0) > 0 ? 1 : 0,
          deckVib: Math.min(1, Math.abs(boat.rollVelocity ?? 0) * 0.8 + ((st._torqueBlastTimer ?? 0) > 0 ? 0.9 : 0)),
          tempSkin: Math.min(1, (boat.damage?.fires?.length ?? 0) * 0.3),
        });
      }
      stepMusculoController(tc, stepInput, dt);
    }
    else stepBipedTorqueController(tc, stepInput, dt);

    const tst = tc.state;
    const [zMin, zMax] = vesselHull(boat).bounds;
    const deckHalfW = modelDeckWidth(boat, curZ);
    if (!atHelmIdle) {
      // Sync hull deckWalk directly from real Featherstone floating-base pelvis position
      // only once the player has actively walked away from the helm station.
      curX = tst.pos[0] / scaleX;
      curZ = tst.pos[2] / scaleZ;
      curZ = fpClamp(curZ, zMin + 0.58, zMax - 0.42);
      const walkDeckHalfW = modelDeckWidth(boat, curZ);
      const maxHalfX = Math.max(0.14, walkDeckHalfW - 0.34);
      curX = fpClamp(curX, -maxHalfX, maxHalfX);
      walkX = boat.deckWalkX = curX - baseX;
      walkZ = boat.deckWalkZ = curZ - baseZ;
      const targetY = (modelDeck(boat, curZ, curX) - modelDeck(boat, helmZ, helmX)) * vScale;
      boat.deckWalkY = targetY;
    } else {
      // Gently keep the standing physics body near the active windward/moored helm anchor
      // without mutating deckWalkX/Z off 0 (so stepBoatView and moored shroud-clearance stay live).
      if (Math.hypot(tst.pos[0] - rx, tst.pos[2] - rz) > 0.65 && !tc.getUpActive) {
        tst.pos[0] += (rx - tst.pos[0]) * Math.min(1, dt * 6);
        tst.pos[2] += (rz - tst.pos[2]) * Math.min(1, dt * 6);
      }
    }

    st.vx = tst.comVelWorld[0];
    st.vz = tst.comVelWorld[2];
    st.speed = Math.hypot(st.vx, st.vz);
    st.walkWeight = fpClamp(st.speed / 0.85, 0, 1);
    st.stridePhase = tst.gaitPhase;

    // Extract real 3D skull eye displacement relative to standing nominal eye (rx, curDeckY + 1.66, rz)
    const eyeW = tc.isMusculo
      ? getMusculoHeadEyeWorld(tc, st._eyeScratch)
      : getBipedHeadEyeWorld(tc, st._eyeScratch);
    const nominalDeckY = modelDeck(boat, curZ, curX) * vScale;
    const nominalEyeY = nominalDeckY + 1.66;
    const rawOffX = eyeW.x - curX * scaleX;
    const rawOffY = eyeW.y - nominalEyeY;
    const rawOffZ = eyeW.z - curZ * scaleZ;
    const fell = tst.fallen || tc.passive;
    // Keep the first-person camera comfortably inside the bulwarks and above the sheer rail
    // even during a deck stumble so walking never clips outside the hull planks or under a pier.
    const hullSafeHalfX = Math.max(0.18, deckHalfW * scaleX - 0.24);
    const clampedEyeWorldX = fpClamp(curX * scaleX + fpClamp(rawOffX, -0.35, 0.35), -hullSafeHalfX, hullSafeHalfX);
    st.eyeOffsetHull[0] = clampedEyeWorldX - curX * scaleX;
    st.eyeOffsetHull[1] = fpClamp(rawOffY, fell ? -0.52 : -0.32, 0.24);
    st.eyeOffsetHull[2] = fpClamp(rawOffZ, -0.35, 0.35);

    const uBalActor = hullVecToActorLocal(inertial.uBalanceHull, actorYaw);
    st.comX = fpClamp(tst.comWorld[0] - curX * scaleX, -0.25, 0.25);
    st.comZ = fpClamp(tst.comWorld[2] - curZ * scaleZ, -0.25, 0.25);
    const standPelvY = (tc.isMusculo && !tc.ready ? tc.fallback?.model?.standPelvisY : tc.model?.standPelvisY) ?? 0.9534;
    st.comDropY = Math.max(0, standPelvY - (tst.pos[1] - nominalDeckY));
    const thOff = BIPED_BODY.THORAX * 9;
    if (tst.R_w.length > thOff + 7) {
      st.trunkRoll = fpClamp(Math.asin(fpClamp(-tst.R_w[thOff + 1], -1, 1)), -0.6, 0.6);
      st.trunkPitch = fpClamp(Math.asin(fpClamp(tst.R_w[thOff + 7], -1, 1)), -0.6, 0.6);
    } else {
      const headUpLocal = hullVecToActorLocal([eyeW.upX, eyeW.upY, eyeW.upZ], actorYaw);
      st.trunkRoll = fpClamp(Math.asin(fpClamp(-headUpLocal[0], -1, 1)), -0.6, 0.6);
      st.trunkPitch = fpClamp(Math.asin(fpClamp(headUpLocal[2], -1, 1)), -0.6, 0.6);
    }
    st.exertion = fpClamp(0.14 + st.speed * 0.18 + Math.hypot(uBalActor[0], uBalActor[2]) * 0.65, 0.12, 1.5);
    st.blastFlinchY *= Math.exp(-dt * 7.5);
    st.blastRoll *= Math.exp(-dt * 8.5);

    // Physical vestibulo-ocular horizon roll driven by ship roll + Featherstone skull trim
    const horizonLevelRoll = computeDeckHorizonLevelRoll(boat, viewYaw);
    const skullRightUp = Math.cos(viewYaw) * eyeW.upX + Math.sin(viewYaw) * eyeW.upZ;
    const skullRoll = fpClamp(-Math.atan2(skullRightUp, Math.max(0.25, eyeW.upY)), -0.32, 0.32);
    const headTrim = fpClamp((skullRoll - horizonLevelRoll) * 0.14, -0.05, 0.05);
    const targetRoll = fell
      ? fpClamp(horizonLevelRoll * PLAYER_FP_VESTIBULO_GAIN + skullRoll * 0.35, -PLAYER_FP_MAX_DECK_ROLL_RAD, PLAYER_FP_MAX_DECK_ROLL_RAD)
      : fpClamp(horizonLevelRoll * PLAYER_FP_VESTIBULO_GAIN + headTrim + st.blastRoll, -PLAYER_FP_MAX_DECK_ROLL_RAD, PLAYER_FP_MAX_DECK_ROLL_RAD);
    st.camRollRad += (targetRoll - st.camRollRad) * (1 - Math.exp(-dt * 12));
    return st;
  }

  // 3. Policy-driven deck locomotion: player issues desired velocity; hull gravity & deck friction solve real momentum.
  let cmdVxHull = 0, cmdVzHull = 0;
  if (!inCrowsNest && dt > 1e-6) {
    const mag = Math.hypot(fwdRaw, strRaw);
    const fwd = mag > 1 ? fwdRaw / mag : fwdRaw;
    const str = mag > 1 ? strRaw / mag : strRaw;
    const baseMaxSpeed = Math.max(2.2, Math.min(4.6, (boat.length || 20) * 0.11));
    const speedMps = baseMaxSpeed * (sprint ? 1.38 : 1.0);
    cmdVxHull = (fwd * sy + str * cy) * speedMps;
    cmdVzHull = (-fwd * cy + str * sy) * speedMps;

    // Effective normal force on the oak planks (modulated by vertical wave heave acceleration).
    const normalG = Math.max(2.5, -inertial.gEffHull[1]);
    const mu = DECK_FRICTION_DRY * (1 - wetDeck) + DECK_FRICTION_WET * wetDeck;
    const maxTractionAcc = mu * normalG;

    // Tangential gravity + lateral deck acceleration trying to pull the player downhill across the rolling deck.
    const gTangX = inertial.gEffHull[0];
    const gTangZ = inertial.gEffHull[2];
    const gTangMag = Math.hypot(gTangX, gTangZ);

    // Muscular stride controller tries to track commanded velocity against real hull gravity within shoe friction limits.
    const hasInput = mag > 1e-4;
    const kp = hasInput ? 11.5 : 14.5;
    let muscleAx = (cmdVxHull - st.vx) * kp - gTangX * 0.82;
    let muscleAz = (cmdVzHull - st.vz) * kp - gTangZ * 0.82;
    // Clamp muscular footing force to what dry/wet oak deck friction physically supports.
    const mMag = Math.hypot(muscleAx, muscleAz);
    if (mMag > maxTractionAcc && mMag > 1e-5) {
      const f = maxTractionAcc / mMag;
      muscleAx *= f;
      muscleAz *= f;
    }
    // Standing still on moderate swells stays planted (static boot friction) unless roll/surge genuinely exceeds grip.
    const staticHold = !hasInput && Math.hypot(st.vx, st.vz) < 0.08 && gTangMag < maxTractionAcc * 0.88;
    if (staticHold) {
      st.vx *= Math.exp(-dt * 18);
      st.vz *= Math.exp(-dt * 18);
    } else {
      const netAx = muscleAx + gTangX;
      const netAz = muscleAz + gTangZ;
      st.vx = fpClamp(st.vx + netAx * dt, -5.8, 5.8);
      st.vz = fpClamp(st.vz + netAz * dt, -5.8, 5.8);
    }

    const dxMeters = st.vx * dt;
    const dzMeters = st.vz * dt;
    if (Math.abs(dxMeters) > 1e-7 || Math.abs(dzMeters) > 1e-7) {
      const prevCurX = curX, prevCurZ = curZ;
      curX += dxMeters / scaleX;
      curZ += dzMeters / scaleZ;
      const [zMin, zMax] = vesselHull(boat).bounds;
      curZ = fpClamp(curZ, zMin + 0.55, zMax - 0.38);
      const masts = shipMastsFor(boat);
      for (let mi = 0; mi < masts.length; mi++) {
        const mast = masts[mi];
        const mz = mast.z, clear = (mast.radius ?? mast.r ?? 0.14) + 0.16;
        const mdx = curX, mdz = curZ - mz, md = Math.hypot(mdx, mdz);
        if (md < clear) {
          const nx = md > 1e-4 ? mdx / md : (side || 1);
          const nz = md > 1e-4 ? mdz / md : 0;
          curX = nx * clear;
          curZ = mz + nz * clear;
        }
      }
      const maxHalfX = Math.max(0.18, modelDeckWidth(boat, curZ) - 0.14);
      curX = fpClamp(curX, -maxHalfX, maxHalfX);
      walkX = boat.deckWalkX = curX - baseX;
      walkZ = boat.deckWalkZ = curZ - baseZ;
      // Reflect resolved contact sliding back into velocity so walking into bulwarks/masts bleeds normal momentum cleanly.
      st.vx = ((curX - prevCurX) * scaleX) / dt;
      st.vz = ((curZ - prevCurZ) * scaleZ) / dt;
    }

    if (walkX !== 0 || walkZ !== 0 || Math.abs(boat.deckWalkY || 0) > 1e-5) {
      const targetY = (modelDeck(boat, curZ, curX) - modelDeck(boat, helmZ, helmX)) * vesselVerticalScale(boat);
      boat.deckWalkY ??= targetY;
      boatSpring(boat, 'deckWalkY', targetY, 12, dt);
    }
  } else {
    st.vx = 0;
    st.vz = 0;
  }

  st.speed = Math.hypot(st.vx, st.vz);
  const targetWalkW = fpClamp(st.speed / 0.85, 0, 1);
  st.walkWeight += (targetWalkW - st.walkWeight) * (1 - Math.exp(-dt * 12));
  if (st.speed > 0.05) {
    const strideLen = 1.25 + fpClamp((st.speed - 2.2) / 2.4, 0, 1) * 0.65;
    st.stridePhase = (st.stridePhase + ((st.speed * dt) / strideLen) * Math.PI * 2) % (Math.PI * 2);
  }

  // 4. Crow's-nest / pre-boot fallback kinematics (zero CPU neural MLP — main deck & ashore run on GPU musculo!)
  const uBalActor = hullVecToActorLocal(inertial.uBalanceHull, actorYaw);

  // Spring-damper physical CoM & trunk sway driven by felt ship gravity and damped by human ankle/hip balance.
  const targetComX = fpClamp(uBalActor[0] * 0.085, -0.095, 0.095);
  const targetComZ = fpClamp(uBalActor[2] * 0.075, -0.09, 0.09);
  const kCom = 34, dCom = 11.5;
  st.comVelX += ((targetComX - st.comX) * kCom - st.comVelX * dCom) * dt;
  st.comVelZ += ((targetComZ - st.comZ) * kCom - st.comVelZ * dCom) * dt;
  st.comX = fpClamp(st.comX + st.comVelX * dt, -0.11, 0.11);
  st.comZ = fpClamp(st.comZ + st.comVelZ * dt, -0.11, 0.11);

  const targetTrunkRoll = fpClamp(-uBalActor[0] * 0.42, -0.34, 0.34);
  const targetTrunkPitch = fpClamp(uBalActor[2] * 0.38, -0.30, 0.30);
  const kTr = 28, dTr = 10.5;
  st.trunkRollVel += ((targetTrunkRoll - st.trunkRoll) * kTr - st.trunkRollVel * dTr) * dt;
  st.trunkPitchVel += ((targetTrunkPitch - st.trunkPitch) * kTr - st.trunkPitchVel * dTr) * dt;
  st.trunkRoll = fpClamp(st.trunkRoll + st.trunkRollVel * dt, -0.38, 0.38);
  st.trunkPitch = fpClamp(st.trunkPitch + st.trunkPitchVel * dt, -0.34, 0.34);

  const tiltMag = Math.hypot(uBalActor[0], uBalActor[2]);
  const targetDropY = fpClamp(tiltMag * tiltMag * 0.24 + Math.max(0, inertial.vertGLoad) * 0.012, 0, 0.12);
  st.comDropY += (targetDropY - st.comDropY) * (1 - Math.exp(-dt * 10));
  st.exertion += (fpClamp(0.14 + st.speed * 0.18 + tiltMag * 0.65, 0.12, 1.5) - st.exertion) * (1 - Math.exp(-dt * 2.5));

  st.blastFlinchY *= Math.exp(-dt * 7.5);
  st.blastRoll *= Math.exp(-dt * 8.5);

  // 5. Translate physical balance sway into 1st-person eye offset (hull-local) & vestibulo-ocular horizon roll.
  const bobAmp = st.walkWeight * (0.017 + fpClamp((st.speed - 2.2) / 2.4, 0, 1) * 0.015);
  const bobY = Math.sin(st.stridePhase * 2) * bobAmp;
  const bobSide = Math.cos(st.stridePhase) * bobAmp * 0.45;

  const eyeActorX = fpClamp(st.comX * 0.65 - Math.sin(st.trunkRoll * 0.45) * 0.24 + bobSide, -0.14, 0.14);
  const eyeActorZ = fpClamp(st.comZ * 0.65 + Math.sin(st.trunkPitch * 0.45) * 0.22, -0.14, 0.14);
  const eyeActorY = fpClamp(
    -st.comDropY * 0.65 - fpClamp(inertial.vertGLoad * 0.016, -0.05, 0.06) + bobY - st.blastFlinchY,
    -0.22,
    0.09,
  );

  // Rotate actor-local eye offset back into hull-local space (+X starboard, +Y up, -Z bow).
  const ca = Math.cos(actorYaw), sa = Math.sin(actorYaw);
  st.eyeOffsetHull[0] = ca * eyeActorX + sa * eyeActorZ;
  st.eyeOffsetHull[1] = eyeActorY;
  st.eyeOffsetHull[2] = -sa * eyeActorX + ca * eyeActorZ;

  // Human vestibulo-ocular reflex: keeps ~62% of raw ship roll compensated toward the true sea horizon.
  const horizonLevelRoll = computeDeckHorizonLevelRoll(boat, viewYaw);
  const headTrim = fpClamp(-st.trunkRoll * 0.14, -0.048, 0.048);
  const strideBank = fpClamp(-st.turnRate * Math.min(st.speed, 3.5) * 0.008, -0.032, 0.032);
  const targetRoll = fpClamp(
    horizonLevelRoll * PLAYER_FP_VESTIBULO_GAIN + headTrim + strideBank + st.blastRoll,
    -PLAYER_FP_MAX_DECK_ROLL_RAD,
    PLAYER_FP_MAX_DECK_ROLL_RAD,
  );
  st.camRollRad += (targetRoll - st.camRollRad) * (1 - Math.exp(-dt * 12));

  return st;
}

export function createAshoreFirstPersonState() {
  return {
    camRollRad: 0,
    eyeOffsetWorld: [0, 0, 0],
  };
}

/**
 * Computes physical 1st-person eye sway and subtle human horizon roll ashore directly from the
 * GPU musculoskeletal skull (`captainTorqueCtrl`), with lightweight kinematic fallback when absent.
 */
export function stepAshoreFirstPersonCamera(fp, loco, captainPhys, camYaw, rawDt = 1 / 60, captainTorqueCtrl = null) {
  if (!fp) return fp;
  const dt = fpClamp(Number.isFinite(rawDt) ? rawDt : 1 / 60, 0, 0.06);
  const cy = Math.cos(camYaw || 0), sy = Math.sin(camYaw || 0);

  // When the GPU musculoskeletal humanoid is live ashore, derive the 1st-person
  // eye position and subtle vestibulo-ocular horizon roll directly from the real physical skull!
  if (captainTorqueCtrl?.state) {
    fp._eyeScratch ??= { x: 0, y: 0, z: 0, upX: 0, upY: 1, upZ: 0, fwdX: 0, fwdY: 0, fwdZ: 1 };
    const eyeW = captainTorqueCtrl.isMusculo
      ? getMusculoHeadEyeWorld(captainTorqueCtrl, fp._eyeScratch)
      : getBipedHeadEyeWorld(captainTorqueCtrl, fp._eyeScratch);
    const st = captainTorqueCtrl.state;
    const gy = captainTorqueCtrl.lastGroundY ?? (loco?.y ?? 0);
    const fell = st.fallen || captainTorqueCtrl.passive;
    fp.eyeOffsetWorld[0] = fpClamp(eyeW.x - st.pos[0], -0.65, 0.65);
    fp.eyeOffsetWorld[1] = fpClamp(eyeW.y - (gy + 1.65), fell ? -1.48 : -0.45, 0.55);
    fp.eyeOffsetWorld[2] = fpClamp(eyeW.z - st.pos[2], -0.65, 0.65);
    const skullRightUp = cy * eyeW.upX + sy * eyeW.upZ;
    const skullRoll = Math.atan2(skullRightUp, Math.max(0.20, eyeW.upY));
    const targetRoll = fell
      ? fpClamp(skullRoll * 0.75, -0.85, 0.85)
      : fpClamp(skullRoll * 0.28, -PLAYER_FP_MAX_ASHORE_ROLL_RAD, PLAYER_FP_MAX_ASHORE_ROLL_RAD);
    fp.camRollRad += (targetRoll - fp.camRollRad) * (1 - Math.exp(-dt * 12));
    return fp;
  }

  const slopeRoll = loco?.slopeRoll ?? 0;
  const bankRoll = loco?.bankRoll ?? 0;
  const leanForward = loco?.leanForward ?? 0;
  const landSquash = loco?.landSquash ?? 0;
  const bobPhase = loco?.headBobPhase ?? 0;
  const bobAmp = loco?.headBobAmp ?? 0;
  void captainPhys;

  const bobY = Math.sin(bobPhase * 2) * bobAmp;
  const bobSide = Math.cos(bobPhase) * bobAmp * 0.44;
  const leanFwdOffset = fpClamp(leanForward * 0.14, -0.06, 0.09);

  // World-space eye displacement (forward along (sy, -cy), right along (cy, sy)).
  fp.eyeOffsetWorld[0] = sy * leanFwdOffset + cy * bobSide;
  fp.eyeOffsetWorld[1] = -landSquash * 0.24 - (loco?.camLandDip ?? 0) * 0.65 + bobY;
  fp.eyeOffsetWorld[2] = -cy * leanFwdOffset + sy * bobSide;

  // Subtle visceral roll into sharp turns, lateral cross-slopes, and stride weight transfer.
  const cornerRoll = -bankRoll * 0.22;
  const latSlopeRoll = -slopeRoll * 0.11;
  const strideRoll = Math.cos(bobPhase) * bobAmp * 0.38;
  const targetRoll = fpClamp(
    cornerRoll + latSlopeRoll + strideRoll,
    -PLAYER_FP_MAX_ASHORE_ROLL_RAD,
    PLAYER_FP_MAX_ASHORE_ROLL_RAD,
  );
  fp.camRollRad += (targetRoll - fp.camRollRad) * (1 - Math.exp(-dt * 11));
  return fp;
}
