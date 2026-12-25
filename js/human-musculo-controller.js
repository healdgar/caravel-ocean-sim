// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// High-level live locomotion controller for Waterworld's GPU 65-segment, 104-DOF, 803-muscle human body.
// Drop-in interface parity with js/biped-torque-controller.js so Captain ashore, First Mate ashore,
// and crew automatically run on the GPU musculoskeletal engine once assets load (~80 ms) with seamless
// fallback during boot.
import { HB_CONTROL_DT } from './human-body-sim.js';
import { HUMAN_TASK } from './human-policy.js';
import { resolveActorOutfitId } from './human-body-morph.js';
import { sampleEmotePoseIndices, EMOTE_POSE_ORDER, WORK_POSE_ORDER } from './human-action-poses.js';
import { WORLD_GRAVITY_MPS2, COBBLE_FRICTION } from './world-physics-core.js';
import {
  createBipedTorqueController,
  resetBipedTorqueController,
  initDeckTorqueStance,
  stepBipedTorqueController,
  getBipedHeadEyeWorld,
} from './biped-torque-controller.js';
import { bipedPelvisHeading } from './biped-torque-policy.js';

const muscClamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

let activeMusculoRuntime = null;
let globalMusculoModeOverride = null; // null = 'auto', or 'walk' | 'stand' | 'standup' | 'crawl' | 'rise'

export function setGlobalMusculoRuntime(runtime) {
  activeMusculoRuntime = runtime;
}

export function getGlobalMusculoRuntime() {
  return activeMusculoRuntime;
}

export function setGlobalMusculoMode(mode = null) {
  globalMusculoModeOverride = (!mode || mode === 'auto') ? null : String(mode);
  return globalMusculoModeOverride ?? 'auto';
}

function makeMusculoStateShim(x = 0, y = 0.9534, z = 0, yaw = 0) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  return {
    pos: new Float64Array([x, y, z]),
    R_w: new Float64Array([cy, 0, sy, 0, 1, 0, -sy, 0, cy]),
    comWorld: new Float64Array([x, y, z]),
    comVelWorld: new Float64Array([0, 0, 0]),
    headHeight: y + 0.62,
    footContactL: true,
    footContactR: true,
    palmContactL: false,
    palmContactR: false,
    footForceL: 370,
    footForceR: 370,
    nonFootContactForce: 0,
    fallen: false,
    gaitPhase: 0,
    energyUsedJ: 0,
    payloadMassL: 0,
    payloadMassR: 0,
    payloadMassThorax: 0,
  };
}

function syncShimFromTelemetry(ctrl, tel) {
  const st = ctrl.state;
  st.pos[0] = tel[0]; st.pos[1] = tel[1]; st.pos[2] = tel[2];
  const yaw = tel[3];
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const upY = muscClamp(tel[19], -1, 1);
  // Keep R_w[2], R_w[8] exact for bipedPelvisHeading(st) and R_w[4] exact for upright checks!
  st.R_w[0] = cy; st.R_w[1] = 0; st.R_w[2] = sy;
  st.R_w[3] = 0; st.R_w[4] = upY; st.R_w[5] = 0;
  st.R_w[6] = -sy; st.R_w[7] = 0; st.R_w[8] = cy;
  st.comVelWorld[0] = tel[4]; st.comVelWorld[1] = tel[5]; st.comVelWorld[2] = tel[6];
  st.comWorld[0] = tel[7]; st.comWorld[1] = tel[8]; st.comWorld[2] = tel[9];
  st.headHeight = tel[20];
  st.footForceL = tel[21];
  st.footForceR = tel[22];
  const flags = tel[23] | 0;
  st.footContactL = Boolean(flags & 1);
  st.footContactR = Boolean(flags & 2);
  st.fallen = Boolean(flags & 4);
  st.palmContactL = Boolean(flags & 8);
  st.palmContactR = Boolean(flags & 16);
  st.kneesCleared = Boolean(flags & 32);
  st.ballsDown = Boolean(flags & 64);
  ctrl.eyeWorld[0] = tel[10]; ctrl.eyeWorld[1] = tel[11]; ctrl.eyeWorld[2] = tel[12];
  ctrl.headUp[0] = tel[13]; ctrl.headUp[1] = tel[14]; ctrl.headUp[2] = tel[15];
  ctrl.headFwd[0] = tel[16]; ctrl.headFwd[1] = tel[17]; ctrl.headFwd[2] = tel[18];
}

function buildPhenoForController(ctrl, opts = null) {
  const src = opts?.biometrics ?? ctrl.biometrics ?? null;
  const sexStr = opts?.sex ?? ctrl.sex;
  const sexXY = src?.sexXY != null ? Boolean(src.sexXY) : (sexStr !== 'female' && sexStr !== 'f');
  const ageYears = opts?.ageYears ?? ctrl.ageYears;
  if (src) {
    const needSex = src.sexXY == null;
    const needAge = src.ageYears == null && Number.isFinite(ageYears);
    return (needSex || needAge) ? { ...src, ...(needSex ? { sexXY } : {}), ...(needAge ? { ageYears } : {}) } : src;
  }
  return { sexXY, ageYears: Number.isFinite(ageYears) ? ageYears : 28 };
}

function actorAgeYears(actor) {
  if (!actor) return undefined;
  if (Number.isFinite(actor.ageYears)) return actor.ageYears;
  if (Number.isFinite(actor.biometrics?.ageYears)) return actor.biometrics.ageYears;
  if (Number.isFinite(actor.soul?.age)) return actor.soul.age;
  if (Number.isFinite(actor.age)) return actor.age;
  return undefined;
}

export function setMusculoBio(ctrl, { biometrics = undefined, outfitId = undefined, sex = undefined, ageYears = undefined, actor = null } = {}) {
  if (!ctrl) return ctrl;
  if (actor) {
    if (biometrics === undefined && actor.biometrics) biometrics = actor.biometrics;
    if (sex === undefined && actor.sex) sex = actor.sex === 'female' ? 'female' : 'male';
    if (ageYears === undefined) ageYears = actorAgeYears(actor);
    if (outfitId === undefined) outfitId = resolveActorOutfitId(actor);
  }
  if (biometrics !== undefined) ctrl.biometrics = biometrics;
  if (outfitId !== undefined) ctrl.outfitId = outfitId;
  if (sex !== undefined) ctrl.sex = sex;
  if (ageYears !== undefined) ctrl.ageYears = ageYears;
  const rt = activeMusculoRuntime;
  if (rt?.ready && ctrl.slot >= 0) {
    rt.setActorBio(ctrl.slot, buildPhenoForController(ctrl), ctrl.outfitId ?? (ctrl.sex === 'female' ? 'villager-female' : 'sailor-male'));
  }
  return ctrl;
}

export function createMusculoController({ sex = 'male', x = 0, z = 0, yaw = 0, groundY = 0, allowDeck = false, noFallback = false, reserveSlots = 0, biometrics = null, outfitId = null, ageYears = 28, actor = null } = {}) {
  if (actor) {
    if (!biometrics && actor.biometrics) biometrics = actor.biometrics;
    if (!outfitId) outfitId = resolveActorOutfitId(actor);
    const aAge = actorAgeYears(actor);
    if (Number.isFinite(aAge)) ageYears = aAge;
    if (actor.sex) sex = actor.sex === 'female' ? 'female' : 'male';
  }
  const fallback = noFallback ? null : createBipedTorqueController({ sex, x, z, yaw });
  const shim = makeMusculoStateShim(x, groundY + 0.9534, z, yaw);
  const ctrl = {
    isMusculo: true,
    sex,
    biometrics,
    outfitId: outfitId ?? (sex === 'female' ? 'villager-female' : 'sailor-male'),
    ageYears,
    allowDeck,
    noFallback: Boolean(noFallback),
    reserveSlots: Math.max(0, reserveSlots | 0),
    fallback,
    slot: -1,
    gpuSynced: false,
    _pendingReset: { x, z, yaw, groundY, sx: 0, sz: 0, mu: COBBLE_FRICTION, mode: 0 },
    accumDt: 0,
    passive: false,
    cmdSpeed: 0,
    smoothSpeed: 0,
    effCmdSpeed: 0,
    cmdYawRate: 0,
    lastGroundY: groundY,
    lastSlopePitch: 0,
    lastSlopeRoll: 0,
    activeSkill: noFallback ? 'idle-wait' : 'fallback',
    brakeTimer: 0,
    brakeYaw: yaw,
    standBraked: false,
    fallenTimer: 0,
    riseStage: 1,
    riseLead: 1,
    swordPrev: 0,
    swordCur: 0,
    swordBlend: 1,
    modeOverride: null,
    handPresetL: null,
    handPresetR: null,
    eyeWorld: new Float64Array([x, groundY + 1.65, z]),
    headUp: new Float64Array([0, 1, 0]),
    headFwd: new Float64Array([Math.sin(yaw), 0, Math.cos(yaw)]),
    _extForce: [0, 0, 0],
    _shim: shim,
    get ready() {
      return Boolean(activeMusculoRuntime?.ready && this.slot >= 0 && this.gpuSynced);
    },
    get state() {
      return (this.ready || !this.fallback) ? this._shim : this.fallback.state;
    },
  };
  return ctrl;
}

export function resetMusculoController(ctrl, opts = {}) {
  if (!ctrl) return ctrl;
  const x = opts.x ?? 0;
  const z = opts.z ?? 0;
  const yaw = opts.yaw ?? 0;
  const groundY = opts.groundY ?? (opts.surface?.y ?? 0);
  const s = opts.surface;
  const ny = Math.max(0.25, s?.ny ?? 1);
  const sx = Number.isFinite(opts.sx) ? opts.sx : (s ? muscClamp(-(s.nx ?? 0) / ny, -0.45, 0.45) : 0);
  const sz = Number.isFinite(opts.sz) ? opts.sz : (s ? muscClamp(-(s.nz ?? 0) / ny, -0.45, 0.45) : 0);
  const mu = Number.isFinite(opts.mu) ? opts.mu : (s?.mu ?? COBBLE_FRICTION);
  const mode = opts.quad ? 1 : 0;
  if (ctrl.fallback) {
    if (ctrl.allowDeck && opts.gravity) initDeckTorqueStance(ctrl.fallback, opts);
    else resetBipedTorqueController(ctrl.fallback, opts);
  }
  ctrl._pendingReset = { x, z, yaw, groundY, sx, sz, mu, mode };
  ctrl.accumDt = 0;
  ctrl.cmdSpeed = 0;
  ctrl.smoothSpeed = 0;
  ctrl.effCmdSpeed = 0;
  ctrl.lastGroundY = groundY;
  ctrl.brakeTimer = 0;
  ctrl.brakeYaw = yaw;
  ctrl.standBraked = false;
  ctrl.fallenTimer = 0;
  ctrl.riseStage = 1;
  if (opts.biometrics !== undefined || opts.outfitId !== undefined || opts.actor) {
    setMusculoBio(ctrl, opts);
  }
  const rt = activeMusculoRuntime;
  if (rt?.ready) {
    if (ctrl.slot < 0) ctrl.slot = rt.allocActor(ctrl.reserveSlots || 0);
    if (ctrl.slot >= 0) {
      rt.setActorBio(ctrl.slot, buildPhenoForController(ctrl), ctrl.outfitId);
      rt.resetActor(ctrl.slot, { x, groundY, z, yaw, sx, sz, mu, mode });
      ctrl.gpuSynced = true;
      syncShimFromTelemetry(ctrl, rt.getTelemetry(ctrl.slot));
    } else {
      ctrl.gpuSynced = false;
    }
  } else {
    ctrl.gpuSynced = false;
  }
  return ctrl;
}

export function releaseMusculoController(ctrl) {
  if (!ctrl) return;
  if (ctrl.slot >= 0 && activeMusculoRuntime) {
    activeMusculoRuntime.freeActor(ctrl.slot);
  }
  ctrl.slot = -1;
  ctrl.gpuSynced = false;
}

export function stepMusculoController(ctrl, input = {}, rawDt = 1 / 60) {
  if (!ctrl) return ctrl;
  const dt = muscClamp(Number.isFinite(rawDt) ? rawDt : 1 / 60, 0, 0.05);
  const rt = activeMusculoRuntime;

  // Fallback smoothly during initial ~80 ms asset download (or stay zero-CPU if noFallback: true).
  if (!rt?.ready || !rt.hasSkill('walk')) {
    if (ctrl.noFallback || !ctrl.fallback) {
      ctrl.activeSkill = 'idle-wait';
      return ctrl;
    }
    ctrl.activeSkill = 'fallback';
    ctrl.fallback.passive = input.passive != null ? Boolean(input.passive) : ctrl.passive;
    stepBipedTorqueController(ctrl.fallback, input, dt);
    ctrl.lastGroundY = ctrl.fallback.lastGroundY;
    ctrl.lastSlopePitch = ctrl.fallback.lastSlopePitch;
    ctrl.lastSlopeRoll = ctrl.fallback.lastSlopeRoll;
    ctrl.cmdSpeed = ctrl.fallback.cmdSpeed;
    ctrl.effCmdSpeed = ctrl.fallback.effCmdSpeed;
    return ctrl;
  }

  // First frame once GPU runtime becomes ready: seamlessly adopt live position & heading!
  if (ctrl.slot < 0) ctrl.slot = rt.allocActor(ctrl.reserveSlots || 0);
  if (ctrl.slot < 0) {
    if (ctrl.noFallback || !ctrl.fallback) {
      ctrl.activeSkill = 'pool-wait';
      return ctrl;
    }
    // Pool full: stay cleanly on fallback rather than crashing.
    stepBipedTorqueController(ctrl.fallback, input, dt);
    return ctrl;
  }
  if (!ctrl.gpuSynced) {
    const pr = ctrl._pendingReset;
    const fst = ctrl.fallback?.state;
    const x0 = fst ? fst.pos[0] : (pr?.x ?? ctrl._shim.pos[0]);
    const z0 = fst ? fst.pos[2] : (pr?.z ?? ctrl._shim.pos[2]);
    const yaw0 = fst ? bipedPelvisHeading(fst) : (pr?.yaw ?? 0);
    const s0 = input.sampleSurface ? input.sampleSurface(x0, z0) : { y: pr?.groundY ?? ctrl.lastGroundY, nx: 0, ny: 1, nz: 0, mu: pr?.mu ?? COBBLE_FRICTION };
    const gy0 = Number.isFinite(s0?.y) ? s0.y : (pr?.groundY ?? ctrl.lastGroundY);
    const ny0 = Math.max(0.25, s0?.ny ?? 1);
    rt.setActorBio(ctrl.slot, buildPhenoForController(ctrl), ctrl.outfitId);
    rt.resetActor(ctrl.slot, {
      x: x0, groundY: gy0, z: z0, yaw: yaw0,
      sx: -(s0?.nx ?? 0) / ny0, sz: -(s0?.nz ?? 0) / ny0, mu: s0?.mu ?? COBBLE_FRICTION, mode: pr?.mode ?? 0,
    });
    ctrl.gpuSynced = true;
  } else if (input.biometrics !== undefined || input.outfitId !== undefined || input.actor) {
    setMusculoBio(ctrl, input);
  }

  // Pull latest non-blocking GPU telemetry into ctrl._shim.
  const tel = rt.getTelemetry(ctrl.slot);
  syncShimFromTelemetry(ctrl, tel);
  const st = ctrl._shim;
  const passive = input.passive != null ? Boolean(input.passive) : ctrl.passive;
  ctrl.passive = passive;

  const px = st.pos[0], py = st.pos[1], pz = st.pos[2];
  const heading = tel[3];
  const surf = input.sampleSurface ? input.sampleSurface(px, pz) : { y: 0, nx: 0, ny: 1, nz: 0, mu: COBBLE_FRICTION };
  const gy = Number.isFinite(surf?.y) ? surf.y : 0;
  const ny = Math.max(0.25, surf?.ny ?? 1);
  const sx = muscClamp(-(surf?.nx ?? 0) / ny, -0.45, 0.45);
  const sz = muscClamp(-(surf?.nz ?? 0) / ny, -0.45, 0.45);
  const floorD = gy - sx * px - sz * pz;
  const ch = Math.cos(heading), sh = Math.sin(heading);
  ctrl.lastGroundY = gy;
  ctrl.lastSlopePitch = Math.atan(sx * sh + sz * ch);
  ctrl.lastSlopeRoll = Math.atan(sx * ch - sz * sh);

  // Wall/building/bulwark obstacle pushback (mass-scaled gentle physical contact + tangential steering deflection,
  // so no sailor, child, or elder is ever rugby-tackled off their feet by brushing a curved ship rail or wall!).
  const actorSt = rt.getActorStature?.(ctrl.slot) || 1.0;
  const actorStandY = rt.getActorStandY?.(ctrl.slot) || rt.standPelvisY || 0.95;
  const actorMassScale = muscClamp(actorSt * actorSt * actorSt, 0.25, 1.65);
  const extF = ctrl._extForce;
  extF[0] = input.externalForcePelvis ? input.externalForcePelvis[0] : 0;
  extF[1] = input.externalForcePelvis ? input.externalForcePelvis[1] : 0;
  extF[2] = input.externalForcePelvis ? input.externalForcePelvis[2] : 0;
  let obsHit = null;
  if (input.sampleObstacle) {
    const obs = input.sampleObstacle(px, py, pz, 0.28 * actorSt);
    if (obs && obs.pen > 0) {
      obsHit = obs;
      const vn = st.comVelWorld[0] * obs.nx + st.comVelWorld[2] * obs.nz;
      // Gentle mass-scaled physical contact pushback so brushing a curved ship bulwark or stone wall
      // deflects smoothly without ever rugby-tackling a sailor or townsfolk off their feet.
      const fPush = muscClamp((obs.pen * 260 + Math.max(0, -vn) * 32) * actorMassScale, 0, 52 * actorMassScale);
      extF[0] += obs.nx * fPush;
      extF[2] += obs.nz * fPush;
    }
  }

  let desiredHeading = Number.isFinite(input.desiredHeading) ? input.desiredHeading : heading;
  if (obsHit) {
    const wx = Math.sin(desiredHeading), wz = Math.cos(desiredHeading);
    const into = wx * obsHit.nx + wz * obsHit.nz;
    if (into < 0.25) {
      // Deflect walking heading cleanly along/inboard of the bulwark or wall so characters steer clear instead of pushing into it.
      const pushIn = (0.35 - into);
      const sxDir = wx + obsHit.nx * pushIn;
      const szDir = wz + obsHit.nz * pushIn;
      if (Math.hypot(sxDir, szDir) > 1e-4) desiredHeading = Math.atan2(sxDir, szDir);
    }
  }
  const headingErr = Math.abs(Math.atan2(Math.sin(desiredHeading - heading), Math.cos(desiredHeading - heading)));
  const rawSpeed = muscClamp(Number(input.cmdSpeed) || 0, 0, 8.5);
  // Real humans pivot before sprinting: cap speed to brisk walk while turning >45 deg from standstill/walk,
  // and ramp smoothly once aligned so Shift+180° spin pivots cleanly on Walk then launches into Run/Sprint!
  const alignedSpeed = (ctrl.activeSkill !== 'run' && ctrl.activeSkill !== 'sprint' && headingErr > 0.75) ? Math.min(rawSpeed, 1.45) : rawSpeed;
  if (alignedSpeed < 0.16) {
    ctrl.smoothSpeed = 0;
  } else if (alignedSpeed > ctrl.smoothSpeed) {
    const startFloor = Math.max(ctrl.smoothSpeed, Math.min(alignedSpeed, 1.45));
    const accel = alignedSpeed > 4.0 ? 2.4 : 1.4;
    ctrl.smoothSpeed = Math.min(alignedSpeed, startFloor + accel * dt);
  } else {
    ctrl.smoothSpeed = Math.max(alignedSpeed, ctrl.smoothSpeed - 2.6 * dt);
  }
  const curSpd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
  ctrl.cmdSpeed = rawSpeed;
  ctrl.effCmdSpeed = curSpd;

  const ACT_WORK0 = EMOTE_POSE_ORDER.length;
  const ACT_SWORD0 = ACT_WORK0 + WORK_POSE_ORDER.length;
  // Choose active musculoskeletal specialist skill.
  const override = ctrl.modeOverride ?? globalMusculoModeOverride;
  let skill = 'walk';
  let task = HUMAN_TASK.WALK;
  let speedCmd = 0;
  let hasGoal = 0;
  let goalX = 0;
  let goalZ = 0;
  let poseA = -1, poseB = -1, poseT = 0, goalRawX = 0, timeVal = 0;
  let handForceL = input.handForceL ?? null;
  let handForceR = input.handForceR ?? null;
  let rail = input.rail ?? null;

  const hRel = py - gy;
  const footWeightN = st.footForceL + st.footForceR;
  const palmsFree = !st.palmContactL && !st.palmContactR;
  const grounded = st.footContactL || st.footContactR;
  const bothFeet = st.footContactL && st.footContactR;
  const gravIn = input.gravity ?? [0, -WORLD_GRAVITY_MPS2, 0];
  const slopeMag = Math.hypot(sx, sz);
  const deckRollLat = Math.hypot(gravIn[0], gravIn[2]);
  if (ctrl.standBraked && ctrl.activeSkill === 'stand-brake' && rawSpeed < 0.16 && curSpd < 0.20 && bothFeet && !ctrl.allowDeck && slopeMag <= 0.044 && deckRollLat <= 0.35) {
    ctrl.standBraked = false;
  }
  const needBrakedStand = ctrl.standBraked || ctrl.allowDeck || slopeMag > 0.044 || deckRollLat > 0.35;
  const hasStandBrake = rt.hasSkill('stand-brake');
  if (!st.fallen) {
    ctrl.riseStage = 1;
    ctrl.fallenTimer = 0;
  }
  if (override && rt.hasSkill(override)) {
    skill = override;
  } else if (st.fallen && !passive) {
    ctrl.fallenTimer += dt;
    // Allow full physical fall-arrest & floor-to-standing recovery before any soft-lock safety reset.
    if (ctrl.fallenTimer > 6.5 && (hRel < 0.48 * actorStandY || tel[19] < 0.65)) {
      rt.resetActor(ctrl.slot, { x: px, groundY: gy, z: pz, yaw: heading, sx, sz, mu: surf?.mu ?? COBBLE_FRICTION, mode: 0 });
      syncShimFromTelemetry(ctrl, rt.getTelemetry(ctrl.slot));
      ctrl.fallenTimer = 0;
      ctrl.riseStage = 1;
      ctrl.brakeTimer = 0;
      ctrl.standBraked = false;
      skill = (needBrakedStand && hasStandBrake) ? 'stand-brake' : (rt.hasSkill('stand') ? 'stand' : 'walk');
    } else {
      skill = rt.hasSkill('standup') ? 'standup' : (rt.hasSkill('rise') ? 'rise' : 'walk');
    }
  } else if (input.carryMassKg > 0 && rt.hasSkill('carry')) {
    skill = 'carry';
  } else if (input.braceMode && rt.hasSkill('brace')) {
    skill = 'brace';
  } else if (input.haulTension > 0 && rt.hasSkill('haul')) {
    skill = 'haul';
  } else if (input.tillerHelm != null && rt.hasSkill('tiller')) {
    skill = 'tiller';
  } else if (input.swordPose != null && rt.hasSkill('sword')) {
    skill = 'sword';
  } else if (input.activeEmote?.emoteId > 0 && rawSpeed < 0.16 && rt.hasSkill('emote')) {
    skill = 'emote';
  } else if (rawSpeed >= 0.16) {
    // Physical momentum hysteresis: Sprint -> Run -> Walk -> Stand!
    const staySprint = ctrl.activeSkill === 'sprint' && curSpd > 3.60;
    const useSprint = rt.hasSkill('sprint') && (ctrl.smoothSpeed > 4.20 || staySprint);
    const stayRun = (ctrl.activeSkill === 'run' || ctrl.activeSkill === 'sprint') && (curSpd > 1.45 || !bothFeet);
    const useRun = rt.hasSkill('run') && (ctrl.smoothSpeed > 1.75 || stayRun);
    skill = useSprint ? 'sprint' : (useRun ? 'run' : 'walk');
    ctrl.brakeTimer = 0;
    ctrl.standBraked = true;
    ctrl.brakeYaw = desiredHeading;
  } else {
    // Physical multi-stage double-support braking from Sprint -> Run -> Walk -> Stand (zero forward faceplants!).
    if (ctrl.activeSkill === 'sprint' && rt.hasSkill('sprint')) {
      ctrl.brakeTimer += dt;
      if (curSpd <= 3.60 || ctrl.brakeTimer > 0.65) {
        skill = rt.hasSkill('run') ? 'run' : 'walk';
      } else {
        skill = 'sprint';
      }
    } else if (ctrl.activeSkill === 'run' && rt.hasSkill('run')) {
      ctrl.brakeTimer += dt;
      if ((curSpd <= 1.45 && bothFeet) || (curSpd <= 1.50 && grounded && ctrl.brakeTimer > 0.70)) {
        skill = 'walk';
      } else {
        skill = 'run';
      }
    } else if (ctrl.activeSkill === 'walk' && (curSpd > 0.45 * Math.sqrt(Math.max(0.45, actorSt)) || !bothFeet) && ctrl.brakeTimer < 1.50) {
      ctrl.brakeTimer += dt;
      skill = 'walk';
    } else if (needBrakedStand && hasStandBrake) {
      skill = 'stand-brake';
    } else if (rt.hasSkill('stand')) {
      skill = 'stand';
    } else {
      skill = rt.hasSkill('standup') ? 'standup' : (rt.hasSkill('onefoot') ? 'onefoot' : 'walk');
    }
  }

  const steerHeadingFor = (targetYaw, maxTurnRad) => {
    const d = Math.atan2(Math.sin(targetYaw - heading), Math.cos(targetYaw - heading));
    return heading + muscClamp(d, -maxTurnRad, maxTurnRad);
  };
  if (skill === 'walk') {
    task = HUMAN_TASK.WALK;
    const isBraking = rawSpeed < 0.16;
    const froude = Math.sqrt(Math.max(0.45, actorSt));
    speedCmd = isBraking ? 0.25 * froude : muscClamp(rawSpeed, 0.55 * froude, 1.55 * froude);
    hasGoal = 1;
    // Keep locomotion goal strictly inside the policy's trained ±43° steering cone so 90–180° turns arc smoothly!
    const wYaw = steerHeadingFor(isBraking ? ctrl.brakeYaw : desiredHeading, 0.72);
    goalX = px + Math.sin(wYaw) * 30.0;
    goalZ = pz + Math.cos(wYaw) * 30.0;
  } else if (skill === 'run') {
    task = HUMAN_TASK.WALK;
    // Accelerating/cruising uses smoothSpeed [1.65..4.20]; stepping down to walk or stopping uses 0.85 coast along locked travel yaw!
    const isBraking = rawSpeed < 0.16;
    speedCmd = (isBraking || rawSpeed < 1.65) ? 0.85 : muscClamp(ctrl.smoothSpeed, 1.65, 4.20);
    hasGoal = 1;
    const rYaw = steerHeadingFor(isBraking ? ctrl.brakeYaw : desiredHeading, 0.58);
    goalX = px + Math.sin(rYaw) * 30.0;
    goalZ = pz + Math.cos(rYaw) * 30.0;
  } else if (skill === 'sprint') {
    task = HUMAN_TASK.WALK;
    const isBraking = rawSpeed < 0.16;
    speedCmd = (isBraking || rawSpeed < 3.60) ? 2.40 : muscClamp(ctrl.smoothSpeed, 4.20, 8.20);
    hasGoal = 1;
    const sYaw = steerHeadingFor(isBraking ? ctrl.brakeYaw : desiredHeading, 0.48);
    goalX = px + Math.sin(sYaw) * 30.0;
    goalZ = pz + Math.cos(sYaw) * 30.0;
  } else if (skill === 'carry') {
    task = HUMAN_TASK.WALK;
    speedCmd = muscClamp(rawSpeed || 0.85, 0.45, 1.25);
    hasGoal = 1;
    const cYaw = steerHeadingFor(desiredHeading, 0.65);
    goalX = px + Math.sin(cYaw) * 30.0;
    goalZ = pz + Math.cos(cYaw) * 30.0;
    poseA = ACT_WORK0 + 3; poseB = poseA; poseT = 0;
    const halfN = -0.5 * muscClamp(input.carryMassKg || 16, 4, 22) * WORLD_GRAVITY_MPS2;
    if (!handForceL) handForceL = [0, halfN, 0];
    if (!handForceR) handForceR = [0, halfN, 0];
  } else if (skill === 'crawl') {
    task = HUMAN_TASK.CRAWL;
    speedCmd = muscClamp(rawSpeed || 0.35, 0.20, 0.55);
    hasGoal = 1;
    const crYaw = steerHeadingFor(desiredHeading, 0.65);
    goalX = px + Math.sin(crYaw) * 6.0;
    goalZ = pz + Math.cos(crYaw) * 6.0;
  } else if (skill === 'stand' || skill === 'stand-brake') {
    task = HUMAN_TASK.STAND;
  } else if (skill === 'standup') {
    task = HUMAN_TASK.STANDUP;
  } else if (skill === 'onefoot') {
    task = HUMAN_TASK.ONEFOOT;
    goalX = 0; // both feet down
  } else if (skill === 'rise') {
    task = HUMAN_TASK.RISE;
    // Live stage progression matching js/human-rise-poses.js
    if (ctrl.riseStage === 1 && st.ballsDown && hRel > 0.32) ctrl.riseStage = 2;
    else if (ctrl.riseStage === 2 && st.kneesCleared && footWeightN > 180 && hRel > 0.40) ctrl.riseStage = 3;
    else if (ctrl.riseStage === 3 && st.kneesCleared && footWeightN > 360 && tel[19] > 0.35) ctrl.riseStage = 4;
    else if (ctrl.riseStage === 4 && st.kneesCleared && palmsFree && footWeightN > 500 && tel[19] > 0.75) ctrl.riseStage = 5;
    goalX = ctrl.riseLead;
    goalZ = ctrl.riseStage;
  } else if (skill === 'brace') {
    task = HUMAN_TASK.STAND;
    const bm = input.braceMode === 'rail' ? 1 : (input.braceMode === 'mast' ? 2 : 0);
    speedCmd = bm;
    poseA = ACT_WORK0 + bm; poseB = poseA; poseT = 0;
    if (rail && rail[0] > 0.5) { hasGoal = 1; goalX = rail[1]; goalZ = rail[3]; }
  } else if (skill === 'emote') {
    task = HUMAN_TASK.STAND;
    const em = input.activeEmote ?? { emoteId: 1, phase: (performance.now() * 0.0004) % 1 };
    const idx = sampleEmotePoseIndices(em.emoteId, em.phase ?? 0);
    poseA = idx.a; poseB = idx.b; poseT = idx.t;
  } else if (skill === 'haul') {
    task = HUMAN_TASK.STAND;
    poseA = ACT_WORK0 + 4; poseB = ACT_WORK0 + 5;
    poseT = 0.5 - 0.5 * Math.cos((input.haulPhase ?? performance.now() * 0.0045));
    timeVal = poseT;
    hasGoal = 1; goalX = px + Math.sin(desiredHeading) * 4.0; goalZ = pz + Math.cos(desiredHeading) * 4.0;
  } else if (skill === 'tiller') {
    task = HUMAN_TASK.STAND;
    const h = muscClamp(input.tillerHelm ?? 0, -1, 1);
    poseA = ACT_WORK0 + 6; poseB = ACT_WORK0 + 7; poseT = 0.5 + 0.5 * h; goalRawX = h;
  } else if (skill === 'sword') {
    task = HUMAN_TASK.STAND;
    const sp = muscClamp(input.swordPose | 0, 0, 5);
    if (ctrl.activeSkill !== 'sword') { ctrl.swordPrev = sp; ctrl.swordCur = sp; ctrl.swordBlend = 1; }
    else if (sp !== ctrl.swordCur) { ctrl.swordPrev = ctrl.swordCur; ctrl.swordCur = sp; ctrl.swordBlend = 0; }
    else { ctrl.swordBlend = Math.min(1, ctrl.swordBlend + dt * 4.0); }
    poseA = ACT_SWORD0 + ctrl.swordPrev; poseB = ACT_SWORD0 + ctrl.swordCur; poseT = ctrl.swordBlend; timeVal = ctrl.swordBlend;
    if (!handForceR) handForceR = [0, -10.0, 0];
    if (!handForceL) handForceL = [0, -8.0, 0];
  }
  ctrl.activeSkill = skill;

  // Fixed 50 Hz lockstep control tick count for GPU dispatch this frame.
  ctrl.accumDt += dt;
  let ticks = 0;
  while (ctrl.accumDt >= HB_CONTROL_DT - 1e-9 && ticks < 2) {
    ctrl.accumDt -= HB_CONTROL_DT;
    ticks++;
  }
  if (ctrl.accumDt > HB_CONTROL_DT * 2) ctrl.accumDt = 0;

  rt.setActorCommand(ctrl.slot, {
    ticks,
    task,
    policySlot: rt.skillSlot(skill),
    speed: speedCmd,
    goalX,
    goalZ,
    hasGoal,
    floorD,
    sx,
    sz,
    mu: surf?.mu ?? COBBLE_FRICTION,
    gravity: input.gravity ?? [0, -WORLD_GRAVITY_MPS2, 0],
    externalForce: extF,
    passive,
    handForceL,
    handForceR,
    rail,
    poseA,
    poseB,
    poseT,
    goalRawX,
    timeVal,
  });

  // Also keep fallback state roughly synced in case anything inspects it.
  if (ctrl.fallback) ctrl.fallback.lastGroundY = gy;
  return ctrl;
}

export function getMusculoHeadEyeWorld(ctrl, out = { x: 0, y: 0, z: 0, upX: 0, upY: 1, upZ: 0, fwdX: 0, fwdY: 0, fwdZ: 1 }) {
  if (!ctrl?.ready && ctrl?.fallback) return getBipedHeadEyeWorld(ctrl.fallback, out);
  out.x = ctrl.eyeWorld[0]; out.y = ctrl.eyeWorld[1]; out.z = ctrl.eyeWorld[2];
  out.upX = ctrl.headUp[0]; out.upY = ctrl.headUp[1]; out.upZ = ctrl.headUp[2];
  out.fwdX = ctrl.headFwd[0]; out.fwdY = ctrl.headFwd[1]; out.fwdZ = ctrl.headFwd[2];
  return out;
}
