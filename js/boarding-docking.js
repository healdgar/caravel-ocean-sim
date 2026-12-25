// ============================================================================
// WATERWORLD — Ship Boarding, Crew Melee Combat, Pier Docking & Mooring Lines
//
// Implements:
//   1. Boarding a surrendered vessel to take her as a prize without bloodshed,
//      or boarding an active vessel so the crews fight each other along the
//      bulwarks and gangplanks until one side wins based on morale and
//      strength (with women explicitly just as strong as men: 1.0 = 1.0).
//   2. Pier docking & ship-to-ship mooring line sequences: throwing bow, stern,
//      and spring lines onto piers or adjacent vessels, making fast, holding
//      station with spring-damped mooring physics, and casting off.
//   3. The compact mooring state her detail pass draws her lines and gangplanks
//      from (mooringLinesState; js/vessel-detail.js).
// ============================================================================

import { modelDeck, modelDeckWidth, vesselHull } from './hull.js';
import { VESSEL_PIER_LINES, VESSEL_ALONGSIDE_LINES, vesselPierLineFast, vesselAlongsideLineFast } from './vessel-detail.js';
import { clearCrewWounds } from './crew-wounds.js';
import { repairVessel, refloatVessel, stopVesselLeaks, setVesselHullIntegrity } from './vessel-damage.js';
import { applyPirateCrewAttire } from './crew.js';
import { resolveIndigenousCultureRegion } from './coastal-world.js';
import {
  applyIndigenousSupportAction,
  getActiveIndigenousSovereigntyState,
} from './indigenous-sovereignty.js';

// What each prize choice gives, shown to the captain before choosing.
export const PRIZE_STORES = Object.freeze({
  ally: Object.freeze({ food: 10, water: 8 }),
  'gift-indigenous': Object.freeze({ food: 12, water: 12 }),
  'impress-plunder': Object.freeze({ food: 24, water: 18 }),
  'scuttle-repair': Object.freeze({ food: 18, water: 14 }),
});
export const PRIZE_PLUNDERED_CANNONS = 4;
// A prize yields cannon only if she mounts them and our own ship can fight with them.
const prizeMountedCannons = (boat) => (boat?.gunnery?.guns ?? []).filter((gun) => gun.kind !== 'bow').length;
export function prizeCannonCount(prizeBoat, ownBoat) {
  if (!prizeMountedCannons(ownBoat)) return 0;
  return Math.min(PRIZE_PLUNDERED_CANNONS, prizeMountedCannons(prizeBoat));
}
export const PRIZE_SCUTTLE_HULL_REPAIR = 0.55;
const prizeImpressCount = able => Math.max(3, Math.min(8, able > 0 ? Math.ceil(able * 0.5) : 4));

export const FEMALE_BOARDING_STRENGTH = 1.0;
export const MALE_BOARDING_STRENGTH = 1.0;

function bdClamp(x, a, b) {
  return x < a ? a : x > b ? b : x;
}

// Basis vectors matching Waterworld's world coordinate convention (js/vessels.js & js/boat.js):
// heading = 0 -> North (-Z), heading = 90 -> East (+X).
// Forward (bow): (+sin(h), -cos(h))
// Right (starboard): (+cos(h), +sin(h))
function boatBasis(boat) {
  const h = ((boat?.heading ?? 0) * Math.PI) / 180;
  const ch = Math.cos(h), sh = Math.sin(h);
  return {
    h,
    ch,
    sh,
    fwdX: sh,
    fwdZ: -ch,
    rightX: ch,
    rightZ: sh,
  };
}

function boatWorldPoint(boat, lx, ly, lz) {
  const hull = vesselHull(boat);
  const f = hull.frame;
  const sx = (boat.beam ?? f.beam) / f.beam;
  const sy = f.verticalScale ?? 1;
  const sz = (boat.length ?? f.length) / f.length;
  const { rightX, rightZ, fwdX, fwdZ } = boatBasis(boat);
  const x = lx * sx;
  const y = ly * sy;
  const z = lz * sz;
  return [
    (boat.x ?? 0) + x * rightX + z * fwdX,
    (boat.heave ?? 0) + y,
    (boat.z ?? 0) + x * rightZ + z * fwdZ,
  ];
}

// Convert a 3D world point into `boat`'s crew design coordinates [dx, dy, dz]
// (where +dx is starboard, +dy is up, and +dz is aft).
function worldToCrewDesign(boat, wx, wy, wz) {
  const hull = vesselHull(boat);
  const f = hull.frame;
  const sx = (boat.beam ?? f.beam) / f.beam;
  const sy = f.verticalScale ?? 1;
  const sz = (boat.length ?? f.length) / f.length;
  const { rightX, rightZ, fwdX, fwdZ } = boatBasis(boat);
  const rx = wx - (boat.x ?? 0);
  const ry = wy - (boat.heave ?? 0);
  const rz = wz - (boat.z ?? 0);
  const localRight = rx * rightX + rz * rightZ;
  const localAft = -(rx * fwdX + rz * fwdZ);
  return [localRight / sx, ry / sy, localAft / sz];
}

// Compute crew boarding combat power from individual crew strength & battle morale.
// Women and men have identical per-sailor physical strength (1.0).
export function computeBoardingStrength(vesselOrBoat, companyArg = null) {
  const boat = vesselOrBoat?.boat ?? vesselOrBoat ?? {};
  const company = companyArg ?? vesselOrBoat?.crew?.state ?? vesselOrBoat?.company ?? boat?.company ?? null;
  const sailors = company?.crew ?? company?.sailors ?? [];
  const dmg = boat.damage ?? null;
  const cas = dmg?.crewCasualties ?? dmg?.crew ?? null;

  let able = 0;
  let wounded = 0;
  let incapacitated = 0;
  let femaleHands = 0;
  let maleHands = 0;
  let totalStrength = 0;

  if (sailors.length > 0) {
    for (const s of sailors) {
      // Women are just as strong as men (both 1.0)
      const indivStrength = (s.sex === 'female' ? FEMALE_BOARDING_STRENGTH : MALE_BOARDING_STRENGTH) * (s.strength ?? 1.0);
      if (s.sex === 'female') femaleHands++;
      else maleHands++;

      const health = s.health ?? 1.0;
      const fallen = s.casualtyState === 'fallen' || s.wounded === 'incapacitated' || health <= 0.15;
      const hurt = !fallen && (s.casualtyState === 'wounded' || s.wounded === 'wounded' || health < 0.72);
      if (fallen) {
        incapacitated++;
      } else if (hurt) {
        wounded++;
        totalStrength += indivStrength * 0.48;
      } else {
        able++;
        totalStrength += indivStrength;
      }
    }
  } else if (cas) {
    able = Math.max(0, cas.able ?? 10);
    wounded = Math.max(0, cas.wounded ?? 0);
    incapacitated = Math.max(0, cas.killed ?? cas.incapacitated ?? 0);
    femaleHands = Math.floor((able + wounded) / 2);
    maleHands = (able + wounded) - femaleHands;
    totalStrength = able * 1.0 + wounded * 0.48;
  } else {
    able = 12;
    femaleHands = 6;
    maleHands = 6;
    totalStrength = 12.0;
  }

  const morale = bdClamp(
    dmg?.battleMorale ?? cas?.battleMorale ?? company?.morale ?? 0.9,
    0.05,
    1.0,
  );
  // Morale strongly multiplies combat effectiveness in boarding actions
  const moraleMultiplier = 0.30 + 0.70 * morale;
  const effectiveStrength = totalStrength * moraleMultiplier;

  return {
    able,
    wounded,
    incapacitated,
    total: able + wounded + incapacitated,
    femaleHands,
    maleHands,
    meanFemaleStrength: FEMALE_BOARDING_STRENGTH,
    meanMaleStrength: MALE_BOARDING_STRENGTH,
    baseStrength: totalStrength,
    morale,
    moraleMultiplier,
    effectiveStrength,
  };
}

function getVesselCompany(v) {
  return v?.crew?.state ?? v?.company ?? v?.boat?.company ?? null;
}

function assignCrewToRailAction(company, boat, kind, side = 'starboard', { isAttacker = true } = {}) {
  const sailors = company?.crew ?? company?.sailors;
  if (!sailors || !boat) return;
  const sideSign = side === 'port' ? -1 : 1;
  // Space hands strictly along the walkable open waist deck (never stacking multiple bodies at one point,
  // never straddling raised quarterdeck/forecastle sheer cliffs, and always well inboard of the bulwark rail).
  const zSlots = kind === 'mooring'
    ? [-1.95, -1.05, -0.15, 0.72, 1.38]
    : [-2.15, -1.45, -0.75, -0.05, 0.65, 1.30, -1.80, 0.30];
  const maxHands = zSlots.length;
  const waistRefY = modelDeck(boat, 0.0);
  // Prefer deckhands already stationed near the waist so mooring looks natural and avoids vertical deck leaps.
  const candidates = sailors.filter((s) =>
    s &&
    s.id !== 'ines' &&
    s.role !== 'helmsman' &&
    s.role !== 'Helmsman' &&
    !s.seatedPose &&
    !s.overboard &&
    s.casualtyState !== 'fallen' &&
    s.wounded !== 'incapacitated',
  ).sort((a, b) => Math.abs((a.z ?? 0) + 0.3) - Math.abs((b.z ?? 0) + 0.3));

  let idx = 0;
  let partySlot = 0;
  for (const s of candidates) {
    if (idx >= maxHands) break;
    s.home ??= [s.x ?? 0, s.z ?? 0];
    let z = bdClamp(zSlots[idx], -2.35, 1.55);
    let y = modelDeck(boat, z);
    // If a ship's raised castle starts before this z-slot, nudge toward mid-waist so feet stay on one continuous deck.
    if (Math.abs(y - waistRefY) > 0.32) {
      z = bdClamp(z * 0.55, -1.5, 1.15);
      y = modelDeck(boat, z);
    }
    const hb = Math.max(0.35, modelDeckWidth(boat, z) - 0.44);
    const x = sideSign * hb;
    const boardingParty = kind === 'boarding' && isAttacker && (idx % 3 !== 2);
    const plankIndex = (idx % 2 === 0) ? 1 : 2;
    s.x = x;
    s.z = z;
    s.intent = 'work';
    s._snapMusculo = true;
    s.posedOnce = false;
    s.knockbackVx = 0;
    s.knockbackVz = 0;
    s.job = {
      kind,
      stage: 'working',
      side,
      sideSign,
      railX: x,
      railY: y,
      railZ: z,
      boardingParty,
      isAttacker,
      plankIndex,
      partySlot: boardingParty ? (partySlot++) : idx,
      crossProgress: 0,
      crossingGangplank: false,
      engagedMelee: false,
      combatYaw: sideSign * Math.PI * 0.5,
      position: [x, y, z],
      targetX: x,
      targetZ: z,
      workX: x,
      workZ: z,
      elapsed: 0,
      rung: 0,
      timer: 12.0,
      hold: 12.0,
    };
    idx++;
  }
}

function releaseCrewRailAction(company, boat) {
  if (boat) {
    boat.boardingActive = false;
    boat.mooringActive = false;
  }
  const sailors = company?.crew ?? company?.sailors;
  if (!sailors) return;
  for (const s of sailors) {
    if (s.job && (s.job.kind === 'boarding' || s.job.kind === 'mooring')) {
      s.job = null;
      if (Array.isArray(s.home)) {
        s.x = s.home[0];
        s.z = s.home[1];
        s._snapMusculo = true;
        s.posedOnce = false;
      }
    }
  }
}

// Find the closest pier / harbor jetty in the terrain port instances, or
// synthesize a stone/timber quay alongside the ship when near land/harbor.
// How far a heaving line can be got across. Lines go only to something really there.
export const MOORING_LINE_REACH_M = 36;
// A boarding party stands at the rail only while the chase is being gained on: this long with the
// range no nearer and it stands down. The fight's log keeps as many lines as the panel shows.
export const BOARDING_APPROACH_STALL_S = 60;
const COMBAT_LOG_LINES = 12;
export const MOORING_SHIP_REACH_M = 30;
// What of a port's waterfront (js/board-waterfront.js) a ship makes fast to: its moles and its quay.
const MOORING_KINDS = new Set(['pier', 'quay']);

// The nearest point of a pier's footprint to a point in the world.
function pierClosestPoint(inst, offset, px, pz) {
  const cx = (inst.x ?? 0) + offset.x, cz = (inst.z ?? 0) + offset.z;
  const yaw = inst.yaw ?? inst.rotY ?? 0, c = Math.cos(yaw), sn = Math.sin(yaw);
  const dx = px - cx, dz = pz - cz;
  const lx = bdClamp(dx * c - dz * sn, -(inst.width ?? 0) * 0.5, (inst.width ?? 0) * 0.5);
  const lz = bdClamp(dx * sn + dz * c, -(inst.length ?? 0) * 0.5, (inst.length ?? 0) * 0.5);
  return { x: cx + lx * c + lz * sn, z: cz - lx * sn + lz * c };
}

// The nearest real mole or quay within reach of a line, or null: across all active/streamed ports (`terrain.ports`)
// (`env.portWaterfront` to ask of another list). There is no such thing as a pier that exists only because she wants one.
export function findNearestPier(boat, env = {}) {
  const bx = boat?.x ?? 0, bz = boat?.z ?? 0;
  let instances;
  if (Array.isArray(env?.portWaterfront)) {
    instances = env.portWaterfront;
  } else if (Array.isArray(env?.terrain?.ports) && env.terrain.ports.length > 0) {
    instances = [];
    for (const p of env.terrain.ports) {
      if (Array.isArray(p?.waterfront)) instances.push(...p.waterfront);
    }
  } else {
    instances = env?.terrain?.port?.waterfront ?? [];
  }
  const offset = env?.terrain?.getWorldOffset?.() ?? { x: 0, z: 0 };
  let nearest = null, nearestDistance = MOORING_LINE_REACH_M;
  for (const inst of Array.isArray(instances) ? instances : []) {
    if (!inst || !MOORING_KINDS.has(inst.kind)) continue;
    const point = pierClosestPoint(inst, offset, bx, bz);
    const distance = Math.hypot(point.x - bx, point.z - bz);
    if (distance <= nearestDistance) { nearest = { inst, point }; nearestDistance = distance; }
  }
  if (!nearest) return null;
  const { inst, point } = nearest;
  const { rightX, rightZ } = boatBasis(boat);
  const across = (point.x - bx) * rightX + (point.z - bz) * rightZ;
  // Pier longitudinal heading (deg); quay face runs perpendicular to local Z (+90 deg).
  const rawYawDeg = (((-(inst.yaw ?? inst.rotY ?? 0)) * 180) / Math.PI) % 360;
  const pierHeading = ((inst.kind === 'quay' ? rawYawDeg + 90 : rawYawDeg) % 360 + 360) % 360;
  return {
    kind: 'pier',
    label: env?.portLabel || (inst.kind === 'quay' ? 'the quay' : 'the mole'),
    x: point.x,
    y: Math.max(1.25, (inst.y ?? 0) + (inst.deck ?? 1.35)),
    z: point.z,
    heading: pierHeading,
    distance: nearestDistance,
    acrossDistance: Math.abs(across),
    side: across >= 0 ? 'starboard' : 'port',
    closestPoint: (px, pz) => pierClosestPoint(inst, offset, px, pz),
  };
}

function buildLineDescriptorsForPier(boat, pier, side = 'port') {
  const sideSign = side === 'port' ? -1 : 1;
  const { fwdX, fwdZ, rightX, rightZ } = boatBasis(boat);
  const pierSign = sideSign;
  const halfBeam = Math.max(1.8, (boat.beam ?? 3.6) * 0.5);
  const pierDist = halfBeam + 5.2;

  const basePierX = pier?.x ?? ((boat.x ?? 0) + rightX * pierSign * pierDist);
  const basePierZ = pier?.z ?? ((boat.z ?? 0) + rightZ * pierSign * pierDist);
  const basePierY = pier?.y ?? 1.35;

  // 4 classic mooring lines: Bow line, Forward spring, Aft spring, Stern line
  return VESSEL_PIER_LINES.map((sp, i) => {
    const wantX = basePierX + fwdX * sp.pierAlong, wantZ = basePierZ + fwdZ * sp.pierAlong;
    // Each line lands on the pier itself, however she lies to it.
    const bollard = pier?.closestPoint?.(wantX, wantZ) ?? { x: wantX, z: wantZ };
    return {
      name: sp.name,
      index: i,
      shipLocal: vesselPierLineFast(boat, sp.shipZ, sideSign),
      pierWorld: [bollard.x, basePierY, bollard.z],
    };
  });
}

function buildLineDescriptorsForShip(boat, targetBoat, side = 'starboard') {
  const sideSign = side === 'port' ? -1 : 1;
  // Determine which side of targetBoat faces our boat
  const { rightX: tRightX, rightZ: tRightZ } = boatBasis(targetBoat);
  const toPlayerX = (boat.x ?? 0) - (targetBoat.x ?? 0);
  const toPlayerZ = (boat.z ?? 0) - (targetBoat.z ?? 0);
  const targetSideSign = (toPlayerX * tRightX + toPlayerZ * tRightZ) >= 0 ? 1 : -1;

  return VESSEL_ALONGSIDE_LINES.map((sp, i) => ({
    name: sp.name,
    index: i,
    shipLocal: vesselAlongsideLineFast(boat, sp.shipZ, sideSign),
    targetLocal: vesselAlongsideLineFast(targetBoat, sp.targetZ, targetSideSign),
  }));
}

export const BOARDING_ORDERS = Object.freeze({
  PRESS: 'press',
  HOLD: 'hold',
  RAKE: 'rake',
  QUARTER: 'quarter',
});

export function createDockingBoardingState(boat, options = {}) {
  const getCombatBonus = typeof options.getCombatBonus === 'function' ? options.getCombatBonus : () => 0;
  const state = {
    boat,
    company: options.company ?? null,
    getAdditionalVessels: options.getAdditionalVessels ?? (() => []),
    onEvent: options.onEvent ?? null,

    // Docking / Mooring state
    // 'clear' | 'throwing-lines' | 'making-fast' | 'moored' | 'grappled' | 'casting-off'
    mooringPhase: 'clear',
    mooringTargetKind: null, // 'pier' | 'vessel'
    mooringSide: 'port',
    pier: null,
    berthX: null,
    berthZ: null,
    berthHeading: null,
    pierNormalX: 0,
    pierNormalZ: 0,
    lateralGap: 0,
    lateralSpeed: 0,
    haulVx: 0,
    haulVz: 0,
    terrain: null,
    targetVessel: null,
    lineProgress: 0,    // 0 = coiled aboard, 1 = landed on bollard/rail
    lineTension: 0,     // 0 = slack/flying, 1 = taut made fast
    gangplankProgress: 0, // 0 = stowed, 1 = bridged across bulwarks
    phaseTimer: 0,
    lines: [],

    // Boarding & Combat state
    // 'none' | 'approaching' | 'grappling' | 'capturing-surrendered' | 'boarding-melee' | 'captured' | 'repulsed'
    boardingPhase: 'none',
    boardingMode: null, // 'surrendered' | 'fight'
    boardingOrder: 'press', // 'press' | 'hold' | 'rake' | 'quarter'
    boardingTimer: 0,
    // While 'approaching': seconds since the range last closed, the nearest she has been, and which
    // ship the order was given for (a pooled hull can come back as another).
    approachStallS: 0,
    approachBestM: Infinity,
    approachEncounter: null,
    combatRoundTimer: 0,
    combatRounds: 0,
    capturedVessels: [],
    lastOutcome: null,
    statusText: 'Lines coiled aboard · Clear of pier and vessels',
    combatLog: [],
  };

  function emit(type, detail = {}) {
    if (typeof state.onEvent === 'function') {
      state.onEvent({ type, state, ...detail });
    }
  }

  // Every line of the fight goes through here, so the log cannot grow past what the panel shows.
  function logCombat(text) {
    state.combatLog.unshift(text);
    if (state.combatLog.length > COMBAT_LOG_LINES) state.combatLog.length = COMBAT_LOG_LINES;
  }

  // Why a boarding party waiting at the rail has nobody left to board, or null while the chase is still there.
  function boardingApproachLost() {
    const vessel = state.targetVessel;
    const tb = vessel?.boat;
    if (!tb) return 'the chase is gone';
    const name = tb.shipName || tb.name || 'the chase';
    if (tb.damage?.sunk) return `${name} has gone down`;
    // A hull that left the sea, or came back as another ship, is not the one the order was given for.
    if (tb.showProw === false || (vessel.currentEncounter ?? null) !== state.approachEncounter) return `${name} is lost to sight`;
    return null;
  }

  function abandonBoardingApproach(reason) {
    const vessel = state.targetVessel;
    state.boardingPhase = 'none';
    state.boardingMode = null;
    state.approachStallS = 0;
    state.approachBestM = Infinity;
    state.approachEncounter = null;
    // Lines already made fast to a pier or another hull stay as they are; only the boarders stand down.
    const mooringActive = boat.mooringActive;
    releaseCrewRailAction(state.company, boat);
    if (state.mooringPhase === 'clear') state.targetVessel = null;
    else boat.mooringActive = mooringActive;
    state.statusText = `Boarding party stood down: ${reason}.`;
    logCombat(state.statusText);
    emit('boarding-abandoned', { vessel, reason });
  }

  function determineSideToward(tx, tz) {
    const { rightX, rightZ } = boatBasis(boat);
    const dx = tx - (boat.x ?? 0);
    const dz = tz - (boat.z ?? 0);
    return (dx * rightX + dz * rightZ) >= 0 ? 'starboard' : 'port';
  }

  // Throw mooring lines onto a pier and make fast
  function dockAtPier(env = {}, { immediate = false } = {}) {
    const pier = findNearestPier(boat, env);
    if (!pier) {
      state.statusText = 'No pier within reach of a line.';
      return { ok: false, reason: state.statusText };
    }
    const side = pier.side ?? determineSideToward(pier.x, pier.z);
    const sideSign = side === 'port' ? -1 : 1;
    const { rightX, rightZ } = boatBasis(boat);
    const halfBeam = Math.max(1.8, (boat.beam ?? 3.6) * 0.5);
    const fenderGap = halfBeam + 1.35;

    // Furl sails & cut rowing effort immediately upon throwing mooring lines so the hull never drags past the pier!
    boat.sailFore = 0;
    boat.sailMain = 0;
    boat.sailMizzen = 0;
    if (Number.isFinite(boat.rowingEffort)) boat.rowingEffort = 0;
    if (Number.isFinite(boat.rudderTarget)) boat.rudderTarget = 0;

    state.terrain = env?.terrain ?? state.terrain ?? null;
    state.pier = pier;
    // Direction from hull toward the nearest point on the pier face so immediate mooring closes true distance cleanly.
    const toPierX = pier.x - (boat.x ?? 0), toPierZ = pier.z - (boat.z ?? 0);
    const toPierLen = Math.hypot(toPierX, toPierZ);
    state.pierNormalX = toPierLen > 0.25 ? (toPierX / toPierLen) : (rightX * sideSign);
    state.pierNormalZ = toPierLen > 0.25 ? (toPierZ / toPierLen) : (rightZ * sideSign);
    const rawPierDist = toPierLen > 0.25 ? toPierLen : (pier.acrossDistance ?? pier.distance ?? (fenderGap + 3.6));
    state.lateralGap = Math.max(0, rawPierDist - fenderGap);
    state.lateralSpeed = 0;
    state.berthX = (boat.x ?? 0) + state.pierNormalX * state.lateralGap;
    state.berthZ = (boat.z ?? 0) + state.pierNormalZ * state.lateralGap;
    // Choose nearest parallel orientation of the pier/quay so making fast swings the hull neatly alongside.
    const curH = ((boat.heading ?? 0) % 360 + 360) % 360;
    const pH0 = ((pier.heading ?? curH) % 360 + 360) % 360;
    const pH1 = (pH0 + 180) % 360;
    const diffDeg = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
    state.berthHeading = diffDeg(pH0, curH) <= diffDeg(pH1, curH) ? pH0 : pH1;
    state.haulVx = 0;
    state.haulVz = 0;
    state.targetVessel = null;
    state.mooringTargetKind = 'pier';
    state.mooringSide = side;
    boat.mooringSide = side;
    state.boardingPhase = 'none';
    state.boardingMode = null;
    state.gangplankProgress = 0;

    if (immediate) {
      // Align gently toward the pier/quay face before walking in so an angled bow/stern never snags early on the quay wall,
      // while preserving sunlit port waterfront framing (never whipping > 116 deg off shoreBearing at a perpendicular mole).
      const alignHeadingStep = () => {
        if (!Number.isFinite(state.berthHeading) || !Number.isFinite(boat.heading)) return false;
        const hDiff = ((state.berthHeading - boat.heading + 540) % 360) - 180;
        let swing = 0;
        if (Math.abs(hDiff) > 0.5) {
          if (Math.abs(hDiff) <= 35) {
            swing = hDiff;
          } else {
            const maxEase = 16;
            const rawSwing = Math.sign(hDiff) * Math.min(maxEase, Math.abs(hDiff));
            const shoreBrg = env?.terrain?.region?.shoreBearing;
            if (Number.isFinite(shoreBrg)) {
              const curShoreOff = diffDeg(boat.heading, shoreBrg);
              const easedH = ((boat.heading + rawSwing) % 360 + 360) % 360;
              const nextShoreOff = diffDeg(easedH, shoreBrg);
              if (nextShoreOff > 116 && nextShoreOff > curShoreOff) {
                const room = Math.max(0, 116 - curShoreOff);
                swing = Math.sign(hDiff) * Math.min(Math.abs(rawSwing), room);
              } else {
                swing = rawSwing;
              }
            } else {
              swing = rawSwing;
            }
          }
        }
        if (Math.abs(swing) > 0.5) {
          const prevH = boat.heading;
          boat.heading = ((prevH + swing) % 360 + 360) % 360;
          if (state.terrain && typeof state.terrain.constrain === 'function') {
            const blocked = state.terrain.constrain(boat, boat.x, boat.z);
            if (blocked) { boat.heading = prevH; return false; }
          }
          return true;
        }
        return false;
      };
      alignHeadingStep();
      // Lay the vessel physically alongside the pier face (never stranded 30 m out with stretched lines),
      // respecting seabed draft and terrain/structure constraints at every 0.5 m step.
      const draft = boat.hydrodynamics?.draft ?? 2.1;
      const minSafeBed = -(draft + 0.30);
      const stepM = 0.5;
      const maxSteps = Math.min(90, Math.ceil(state.lateralGap / stepM) + 6);
      let alignedRetry = false;
      for (let k = 0; k < maxSteps; k++) {
        const prevX = boat.x ?? 0, prevZ = boat.z ?? 0;
        const cp = pier.closestPoint ? pier.closestPoint(prevX, prevZ) : { x: pier.x, z: pier.z };
        const dxp = cp.x - prevX, dzp = cp.z - prevZ, curDist = Math.hypot(dxp, dzp);
        if (curDist <= fenderGap + 0.15) break;
        const advance = Math.min(stepM, curDist - fenderGap);
        const ux = dxp / Math.max(curDist, 1e-4), uz = dzp / Math.max(curDist, 1e-4);
        const nx = prevX + ux * advance, nz = prevZ + uz * advance;
        if (state.terrain && typeof state.terrain.height === 'function') {
          const bed = state.terrain.height(nx, nz);
          if (Number.isFinite(bed) && bed > minSafeBed) break;
        }
        boat.x = nx;
        boat.z = nz;
        if (state.terrain && typeof state.terrain.constrain === 'function') {
          const blocked = state.terrain.constrain(boat, prevX, prevZ);
          if (blocked) {
            boat.x = prevX;
            boat.z = prevZ;
            if (!alignedRetry && alignHeadingStep()) { alignedRetry = true; continue; }
            break;
          }
        }
      }
      alignHeadingStep();
      const snugPier = findNearestPier(boat, env) ?? pier;
      state.pier = snugPier;
      const snugSide = snugPier.side ?? determineSideToward(snugPier.x, snugPier.z);
      state.mooringSide = snugSide;
      boat.mooringSide = snugSide;
      state.lines = buildLineDescriptorsForPier(boat, snugPier, snugSide);
      state.mooringPhase = 'moored';
      state.lineProgress = 1.0;
      state.lineTension = 1.0;
      state.lateralGap = 0;
      state.phaseTimer = 0;
      boat.surgeVelocity = 0;
      boat.leewayVelocity = 0;
      boat.yawRate = 0;
      boat.mooringActive = false;
      boat.mooringRestraint = 1.0;
      state.statusText = `Moored alongside ${snugPier.label} (${snugSide} lines fast)`;
    } else {
      state.lines = buildLineDescriptorsForPier(boat, pier, side);
      state.mooringPhase = 'throwing-lines';
      state.lineProgress = 0.05;
      state.lineTension = 0.0;
      state.phaseTimer = 0;
      boat.mooringActive = true;
      boat.mooringRestraint = 0.05;
      assignCrewToRailAction(state.company, boat, 'mooring', side);
      state.statusText = `Throwing bow & stern lines to ${pier.label} (${side} side)…`;
    }

    emit('dock-start', { pier, side, immediate });
    return { ok: true, pier, side, phase: state.mooringPhase };
  }

  function shipWithinLineReach({ hostileOnly = false } = {}) {
    let best = null, bestGap = MOORING_SHIP_REACH_M;
    for (const v of state.getAdditionalVessels() ?? []) {
      const tb = v?.boat;
      if (!tb || v.dormantEncounter || tb.showProw === false || tb.damage?.sunk) continue;
      const isHostile = v.faction === 'enemy' || tb.faction === 'enemy' || Boolean(tb.damage?.surrendered);
      if (hostileOnly && !isHostile) continue;
      const gap = Math.hypot((tb.x ?? 0) - (boat.x ?? 0), (tb.z ?? 0) - (boat.z ?? 0)) - ((boat.beam ?? 4.8) + (tb.beam ?? 4.8)) * 0.5;
      if (gap <= bestGap) { best = v; bestGap = gap; }
    }
    return best;
  }
  // What a line thrown now would reach: hostile/surrendered vessel first, then a real pier (never blocked by your own escort!), then friendly vessel.
  function lineTarget(env = state.getLineEnv?.() ?? {}) {
    if (shipWithinLineReach({ hostileOnly: true })) return 'vessel';
    if (findNearestPier(boat, env)) return 'pier';
    return shipWithinLineReach() ? 'vessel' : null;
  }
  function throwLines(env = state.getLineEnv?.() ?? {}) {
    const hostile = shipWithinLineReach({ hostileOnly: true });
    if (hostile) return grappleShip(hostile, { mode: 'moor', pullAlongside: false });
    if (findNearestPier(boat, env)) return dockAtPier(env);
    const friendly = shipWithinLineReach();
    if (friendly) return grappleShip(friendly, { mode: 'moor', pullAlongside: false });
    return dockAtPier(env);
  }

  // Throw grappling/mooring lines onto another ship
  function grappleShip(targetVessel, { mode = 'moor', pullAlongside = true } = {}) {
    if (!targetVessel?.boat) {
      return { ok: false, reason: 'No vessel in range to throw lines' };
    }
    const tb = targetVessel.boat;
    const dx0 = (tb.x ?? 0) - (boat.x ?? 0);
    const dz0 = (tb.z ?? 0) - (boat.z ?? 0);
    const dist0 = Math.hypot(dx0, dz0);
    const maxGrappleDist = MOORING_SHIP_REACH_M + ((boat.beam ?? 4.8) + (tb.beam ?? 4.8)) * 0.5;
    if (dist0 > maxGrappleDist) {
      return {
        ok: false,
        tooFar: true,
        distance: dist0,
        reason: `${tb.shipName || tb.name || 'Target vessel'} is ${Math.round(dist0)} m away — steer within ${Math.round(MOORING_SHIP_REACH_M)} m alongside to throw grappling hooks!`,
      };
    }
    if (pullAlongside) {
      // Only align heading/velocity when already within real grappling reach; never tractor-beam from afar.
      const { rightX, rightZ } = boatBasis(boat);
      const sideSign = (dx0 * rightX + dz0 * rightZ) >= 0 ? 1 : -1;
      const desiredGap = Math.max(6.2, ((boat.beam ?? 4.8) + (tb.beam ?? 4.8)) * 0.68);
      if (dist0 > desiredGap + 6.0 && dist0 <= maxGrappleDist) {
        tb.heading = boat.heading ?? 0;
        tb.surgeVelocity = (boat.surgeVelocity ?? 0) * 0.35;
        tb.leewayVelocity = 0;
      }
    }

    const side = determineSideToward(tb.x ?? 0, tb.z ?? 0);
    const sideSign = side === 'port' ? -1 : 1;
    const { rightX, rightZ } = boatBasis(boat);
    const curDist = Math.hypot((tb.x ?? 0) - (boat.x ?? 0), (tb.z ?? 0) - (boat.z ?? 0));
    const desiredGap = Math.max(5.8, ((boat.beam ?? 4.8) + (tb.beam ?? 4.8)) * 0.65);
    state.pier = null;
    state.berthX = null;
    state.berthZ = null;
    state.pierNormalX = rightX * sideSign;
    state.pierNormalZ = rightZ * sideSign;
    state.lateralGap = Math.max(0, curDist - desiredGap);
    state.lateralSpeed = 0;
    state.haulVx = 0;
    state.haulVz = 0;
    state.targetVessel = targetVessel;
    state.mooringTargetKind = 'vessel';
    state.mooringSide = side;
    state.mooringPhase = 'throwing-lines';
    state.lineProgress = 0.08;
    state.lineTension = 0.0;
    state.phaseTimer = 0;
    state.lines = buildLineDescriptorsForShip(boat, tb, side);

    boat.mooringActive = true;
    assignCrewToRailAction(state.company, boat, 'mooring', side, { isAttacker: true });
    const targetComp = getVesselCompany(targetVessel);
    if (targetComp) {
      const oppSide = side === 'port' ? 'starboard' : 'port';
      assignCrewToRailAction(targetComp, tb, mode === 'board-fight' ? 'boarding' : 'mooring', oppSide, { isAttacker: false });
    }

    state.statusText = `Throwing grappling lines across to ${tb.shipName || tb.name || 'vessel'} (${side} beam)…`;
    emit('grapple-start', { targetVessel, side, mode });
    return { ok: true, targetVessel, side };
  }

  // Complete capture of a vessel (either surrendered or defeated in boarding melee)
  function capturePrizeVessel(targetVessel, captureMethod = 'surrendered') {
    if (!targetVessel?.boat) return null;
    const tb = targetVessel.boat;
    tb.captured = true;
    tb.capturedBy = 'player';
    tb.captureMethod = captureMethod;
    tb.allyConsort = true;
    tb.disarmedPrize = false;
    if (tb.damage) {
      tb.damage.surrendered = false;
      tb.damage.surrenderReason = null;
      tb.damage.battleMorale = Math.max(0.78, tb.damage.battleMorale ?? 0.78);
      tb.damage.moraleState = 'steady';
      stopVesselLeaks(tb.damage);
      if (tb.damage.crewCasualties) {
        tb.damage.crewCasualties.surrendered = false;
        tb.damage.crewCasualties.battleMorale = tb.damage.battleMorale;
      }
    }
    targetVessel.faction = 'friendly';
    targetVessel.isPirate = false;
    tb.faction = 'friendly';
    if (targetVessel.follower) {
      targetVessel.follower.faction = 'friendly';
      targetVessel.follower.encounterMode = null;
      targetVessel.follower.status = `Captured Prize (${tb.shipName || tb.name || 'Prize'})`;
    }
    targetVessel.gunnery?.standDown?.();

    // Hoist the player's colors over the captured prize
    const playerColors = (!boat.colors || boat.colors === 'surrender') ? 'portugal' : boat.colors;
    tb.colors = playerColors;
    tb.battleColors = playerColors;

    // If she was a pirate, her prize crew now wears regular attire or prize colors
    const targetComp = getVesselCompany(targetVessel);
    if (targetComp) {
      applyPirateCrewAttire(targetComp, false);
      releaseCrewRailAction(targetComp, tb);
    }
    releaseCrewRailAction(state.company, boat);
    boat.boardingActive = false;
    tb.boardingActive = false;

    const shipLabel = tb.shipName || tb.name || 'Captured Prize';
    const targetPower = computeBoardingStrength(targetVessel, targetComp);
    const plunder = {
      vesselName: shipLabel,
      captureMethod,
      stores: PRIZE_STORES,
      cannons: prizeCannonCount(targetVessel.boat ?? targetVessel, boat),
      giftCannons: Math.min(6, prizeMountedCannons(targetVessel.boat ?? targetVessel)),
      // Nobody here can be enslaved: Indigenous crews go free, and so do a slaver's captives.
      impressCount: targetVessel.currentEncounter?.archetype?.indigenousAlly ? 0 : prizeImpressCount(targetPower.able || 0),
      indigenousCrew: Boolean(targetVessel.currentEncounter?.archetype?.indigenousAlly),
      freedCaptives: Boolean(targetVessel.currentEncounter?.archetype?.colonialRaider),
      scuttleHullRepair: PRIZE_SCUTTLE_HULL_REPAIR,
      survivingCrew: Math.max(2, targetPower.able || 6),
      timberTonnes: 6,
    };

    if (!state.capturedVessels.includes(targetVessel)) {
      state.capturedVessels.push(targetVessel);
    }
    state.pendingPrizeVessel = targetVessel;
    state.boardingPhase = 'captured';
    state.lastOutcome = {
      outcome: 'captured',
      captureMethod,
      vessel: targetVessel,
      plunder,
    };
    state.statusText = captureMethod === 'surrendered'
      ? `Boarded surrendered ${shipLabel} and took her as a prize! Hoisted ${playerColors} colors.`
      : `Boarding party victorious! Captured ${shipLabel} hand-to-hand and hoisted ${playerColors} colors!`;
    logCombat(state.statusText);
    emit('vessel-captured', { vessel: targetVessel, captureMethod, plunder });
    return state.lastOutcome;
  }

  // Resolve what to do with a captured prize vessel:
  // - 'ally': Put a prize crew aboard and keep her in our fleet as an allied warship
  // - 'impress-plunder': Impress her surviving crew and plunder her cannon & supplies
  // - 'scuttle-repair': Plunder her supplies & raw materials (oak timber, spars, canvas) to repair our boat and scuttle the prize
  function resolvePrizeDisposition(targetVessel = null, disposition = 'ally', { voyage = null, playerVessel = null } = {}) {
    const vessel = targetVessel ?? state.pendingPrizeVessel ?? state.targetVessel ?? state.capturedVessels[state.capturedVessels.length - 1];
    if (!vessel?.boat) {
      return { ok: false, reason: 'No captured prize vessel to dispose of' };
    }
    const tb = vessel.boat;
    const shipLabel = tb.shipName || tb.name || 'Captured Prize';
    const playerColors = (!boat.colors || boat.colors === 'surrender') ? 'portugal' : boat.colors;
    state.pendingPrizeVessel = null;

    if (disposition === 'ally') {
      tb.captured = true;
      tb.allyConsort = true;
      tb.disarmedPrize = false;
      tb.scuttled = false;
      tb.colors = playerColors;
      tb.battleColors = playerColors;
      tb.faction = 'friendly';
      vessel.faction = 'friendly';
      vessel.isPirate = false;
      if (tb.damage) {
        tb.damage.surrendered = false;
        refloatVessel(tb);
        repairVessel(tb, { minHull: 0.68, minRig: 0.75, leaks: true, flooding: true });
        tb.damage.battleMorale = 0.88;
        tb.damage.moraleState = 'steady';
        if (tb.damage.crewCasualties) {
          tb.damage.crewCasualties.surrendered = false;
          tb.damage.crewCasualties.able = Math.max(6, tb.damage.crewCasualties.able || 8);
          tb.damage.crewCasualties.battleMorale = 0.88;
        }
      }
      if (vessel.follower) {
        vessel.follower.faction = 'friendly';
        vessel.follower.encounterMode = null;
        vessel.follower.formation = { trail: 2.2, side: 1.6 };
        vessel.follower.captainOrder = 'full';
        vessel.follower.status = `Allied Prize (${shipLabel})`;
      }
      tb.sailFore = 1;
      tb.sailMain = 1;
      tb.sailMizzen = 1;
      if (voyage?.provisions) {
        voyage.provisions.water = Math.min(90, (voyage.provisions.water ?? 30) + PRIZE_STORES.ally.water);
        voyage.provisions.food = Math.min(120, (voyage.provisions.food ?? 40) + PRIZE_STORES.ally.food);
      }
      if (state.mooringPhase !== 'clear') castOff();
      const summary = `🏴 Prize crew placed aboard ${shipLabel}! She hoists ${playerColors} colors and joins our fleet as an allied consort (+8d water, +10d food).`;
      state.statusText = summary;
      logCombat(summary);
      const res = { ok: true, disposition: 'ally', vessel, summary };
      emit('prize-disposition', res);
      return res;
    }

    if (disposition === 'gift-indigenous' || disposition === 'gift-prize') {
      const lat = voyage?.true?.lat ?? state.terrain?.region?.latitude ?? 18.4;
      const lon = voyage?.true?.lon ?? state.terrain?.region?.longitude ?? -69.9;
      const culture =
        resolveIndigenousCultureRegion(lat, lon) ||
        { id: state.terrain?.region?.indigenousSettlement?.cultureId || 'taino-greater-antilles' };
      const sovRes = applyIndigenousSupportAction(
        culture.id,
        'gift-prize',
        { state: getActiveIndigenousSovereigntyState(), boat, voyage, cannonCount: Math.min(6, prizeMountedCannons(tb)) }
      );
      boat.colors = 'indigenous-confederacy';
      tb.colors = 'indigenous-confederacy';
      tb.allyConsort = true;
      tb.faction = 'friendly';
      vessel.faction = 'friendly';
      if (tb.damage) {
        tb.damage.surrendered = false;
        refloatVessel(tb);
        repairVessel(tb, { minHull: 0.75, minRig: 0.8, leaks: true, flooding: true });
        tb.damage.battleMorale = 0.94;
      }
      if (vessel.follower) {
        vessel.follower.faction = 'friendly';
        vessel.follower.encounterMode = null;
        vessel.follower.formation = { trail: 2.0, side: -1.8 };
        vessel.follower.captainOrder = 'full';
        vessel.follower.status = `Sovereign Indigenous Consort (${shipLabel})`;
      }
      tb.sailFore = 1;
      tb.sailMain = 1;
      tb.sailMizzen = 1;
      if (state.mooringPhase !== 'clear') castOff();
      const summary = `🛡️ ${sovRes.summary}`;
      state.statusText = summary;
      logCombat(summary);
      const res = {
        ok: true,
        disposition: 'gift-indigenous',
        vessel,
        sovereigntyResult: sovRes,
        summary,
      };
      emit('prize-disposition', res);
      return res;
    }

    if (disposition === 'impress-plunder') {
      const targetComp = getVesselCompany(vessel);
      const targetSailors = targetComp?.crew ?? targetComp?.sailors ?? [];
      const targetAble = targetSailors.filter(s => s.casualtyState !== 'fallen' && s.wounded !== 'incapacitated').length;
      const pressedCount = vessel.currentEncounter?.archetype?.indigenousAlly ? 0 : prizeImpressCount(targetAble);

      // Pressed hands first fill the places of our wounded and fallen. The visible company is a
      // fixed set of animated actors, so extra hands join the ship's muster, not the deck.
      const playerSailors = state.company?.crew ?? state.company?.sailors ?? [];
      let healed = 0;
      for (const s of playerSailors) {
        if (healed < pressedCount && (s.wounded || s.casualtyState === 'wounded' || s.casualtyState === 'fallen' || (s.health ?? 1) < 1)) {
          s.health = 1.0;
          s.wounded = null;
          s.casualtyState = 'able';
          s.strength = 1.0;
          clearCrewWounds(s); // a pressed hand takes this place
          healed++;
        }
      }
      const dmg = boat.damage;
      if (dmg) {
        dmg.battleMorale = bdClamp((dmg.battleMorale ?? 0.85) + 0.22, 0.2, 1.0);
        dmg.moraleState = 'steady';
        const cas = dmg.crewCasualties ?? dmg.crew;
        if (cas) {
          cas.total = (cas.total ?? 22) + Math.max(0, pressedCount - healed);
          cas.able = Math.min(cas.total, (cas.able ?? 18) + pressedCount);
          cas.wounded = Math.max(0, (cas.wounded ?? 0) - healed);
          cas.battleMorale = dmg.battleMorale;
        }
      }
      if (state.company) {
        state.company.morale = bdClamp((state.company.morale ?? 0.85) + 0.20, 0.2, 1.0);
      }

      // Plunder her cannon, powder, shot, and provisions
      const plunderedGuns = prizeCannonCount(tb, boat);
      boat.plunderedCannons = (boat.plunderedCannons ?? 0) + plunderedGuns;
      if (plunderedGuns > 0) boat.plunderedFirepowerMultiplier = Math.min(2.0, +((boat.plunderedFirepowerMultiplier ?? 1.0) + 0.25).toFixed(2));
      boat.provisionDays = Math.min(120, (boat.provisionDays ?? 60) + 18);
      if (voyage) {
        voyage.morale = Math.min(1.0, (voyage.morale ?? 0.85) + 0.12);
        if (voyage.provisions) {
          voyage.provisions.water = Math.min(90, (voyage.provisions.water ?? 30) + PRIZE_STORES['impress-plunder'].water);
          voyage.provisions.food = Math.min(120, (voyage.provisions.food ?? 40) + PRIZE_STORES['impress-plunder'].food);
        }
      }

      // Disarm the prize and leave her hove-to
      tb.allyConsort = false;
      tb.disarmedPrize = true;
      tb.sailFore = 0;
      tb.sailMain = 0;
      tb.sailMizzen = 0;
      if (vessel.follower) {
        vessel.follower.faction = 'friendly';
        vessel.follower.encounterMode = 'adrift';
        vessel.follower.captainOrder = 'furl';
        vessel.follower.status = `Plundered Hulk (${shipLabel})`;
      }
      vessel.gunnery?.standDown?.();
      if (state.mooringPhase !== 'clear') castOff();

      const summary = `⚓ ${pressedCount ? `Impressed ${pressedCount} able hands into our crew and` : 'Set her crew free and'} took ${plunderedGuns ? `${plunderedGuns} cannon (+25% broadside weight, +18d water, +24d food)` : 'her stores (+18d water, +24d food)'} from ${shipLabel}!`;
      state.statusText = summary;
      logCombat(summary);
      const res = {
        ok: true,
        disposition: 'impress-plunder',
        vessel,
        impressedCount: pressedCount,
        pressedCrew: pressedCount,
        plunderedCannons: plunderedGuns,
        waterDays: 18,
        foodDays: 24,
        summary,
      };
      emit('prize-disposition', res);
      return res;
    }

    if (disposition === 'scuttle-repair') {
      // Salvage oak planking, spars, canvas, cordage, and stores to repair our hull & rigging
      const prevHull = boat.damage?.hullIntegrity ?? 1.0;
      const prevRig = boat.damage?.rigIntegrity ?? 1.0;
      if (boat.damage) {
        repairVessel(boat, { hullGain: PRIZE_SCUTTLE_HULL_REPAIR, minRig: 1, leaks: true, flooding: true, guns: true, fires: true, structure: true });
        boat.damage.battleMorale = Math.min(1.0, (boat.damage.battleMorale ?? 0.85) + 0.15);
      }
      playerVessel?.pose?.restoreGeometry?.();
      boat.rawMaterialsTonnes = (boat.rawMaterialsTonnes ?? 0) + 6;
      boat.provisionDays = Math.min(120, (boat.provisionDays ?? 60) + PRIZE_STORES['scuttle-repair'].water);
      if (voyage) {
        voyage.hull = boat.damage?.hullIntegrity ?? 1.0;
        if (voyage.provisions) {
          voyage.provisions.water = Math.min(90, (voyage.provisions.water ?? 30) + PRIZE_STORES['scuttle-repair'].water);
          voyage.provisions.food = Math.min(120, (voyage.provisions.food ?? 40) + PRIZE_STORES['scuttle-repair'].food);
        }
      }
      if (playerVessel) {
        playerVessel.pose?.updateDamage?.(boat);
        playerVessel.wetness?.updateDamage?.(boat.damage);
      }

      // Cast off and scuttle the prize so she floods and sinks into the sea
      if (state.mooringPhase !== 'clear') castOff();
      tb.allyConsort = false;
      tb.scuttled = true;
      tb.showProw = false;
      tb.sailFore = 0;
      tb.sailMain = 0;
      tb.sailMizzen = 0;
      if (tb.damage) {
        tb.damage.sunk = true;
        setVesselHullIntegrity(tb.damage, 0);
        tb.damage.sinkingDepth = Math.max(2.2, tb.damage.sinkingDepth ?? 2.2);
        tb.damage.floodingSinkage = Math.max(1.8, tb.damage.floodingSinkage ?? 1.8);
        tb.damage.floodingPitch = 0.14;
        tb.damage.floodingRoll = 0.22;
      }
      if (vessel.follower) {
        vessel.follower.status = `Scuttled (${shipLabel} sinking)`;
      }
      vessel.gunnery?.standDown?.();

      const newHullPct = Math.round((boat.damage?.hullIntegrity ?? 1) * 100);
      const summary = `🔨 Stripped ${shipLabel} of oak timber, spars, canvas & stores and scuttled her! Repaired our hull (${Math.round(prevHull * 100)}% → ${newHullPct}%) and rigging (${Math.round(prevRig * 100)}% → 100%), +14d water, +18d food.`;
      state.statusText = summary;
      logCombat(summary);
      const res = {
        ok: true,
        disposition: 'scuttle-repair',
        vessel,
        hullIntegrityAfter: boat.damage?.hullIntegrity ?? 1.0,
        rigIntegrityAfter: boat.damage?.rigIntegrity ?? 1.0,
        rawMaterialsTonnes: boat.rawMaterialsTonnes,
        scuttledSunk: true,
        summary,
      };
      emit('prize-disposition', res);
      return res;
    }

    return { ok: false, reason: `Unknown prize disposition: ${disposition}` };
  }

  // Board a target vessel:
  // - If surrendered -> grapple, lay gangplanks, and take her as a prize without bloodshed.
  // - If not surrendered -> grapple, lay gangplanks, and fight crew-vs-crew based on
  //   morale and strength (women just as strong as men) until one side wins.
  function boardVessel(targetVessel = null, { immediateResolve = false } = {}) {
    const vessel = targetVessel ?? state.targetVessel ?? findNearestBoardableVessel();
    if (!vessel?.boat) {
      return { ok: false, reason: 'No vessel within boarding reach' };
    }
    const tb = vessel.boat;
    const isSurrendered = Boolean(tb.damage?.surrendered || tb.colors === 'surrender');

    const grappleRes = grappleShip(vessel, {
      mode: isSurrendered ? 'board-surrendered' : 'board-fight',
      pullAlongside: !immediateResolve,
    });
    if (!grappleRes.ok) {
      // The order repeated for the same chase keeps the watch already being kept on her.
      const fresh = state.boardingPhase !== 'approaching' || state.targetVessel !== vessel;
      state.targetVessel = vessel;
      state.boardingPhase = 'approaching';
      state.boardingMode = isSurrendered ? 'surrendered' : 'fight';
      const side = determineSideToward(tb.x ?? 0, tb.z ?? 0);
      state.mooringSide = side;
      boat.boardingActive = true;
      assignCrewToRailAction(state.company, boat, 'boarding', side, { isAttacker: true });
      state.statusText = grappleRes.reason || `Stand by grappling irons! Close within ${MOORING_SHIP_REACH_M} m alongside ${tb.shipName || tb.name || 'target vessel'} to throw grappling hooks!`;
      if (fresh) {
        state.approachStallS = 0;
        state.approachBestM = grappleRes.distance ?? Infinity;
        state.approachEncounter = vessel.currentEncounter ?? null;
        logCombat(state.statusText);
      }
      return { ok: false, approaching: true, phase: 'approaching', reason: state.statusText, vessel };
    }

    state.boardingMode = isSurrendered ? 'surrendered' : 'fight';
    state.boardingTimer = 0;
    state.combatRoundTimer = 0;
    state.combatRounds = 0;

    if (isSurrendered) {
      state.boardingPhase = 'capturing-surrendered';
      state.statusText = `Throwing grappling irons & boarding surrendered ${tb.shipName || tb.name || 'vessel'} to take prize possession…`;
      if (immediateResolve) {
        state.mooringPhase = 'grappled';
        state.lineProgress = 1.0;
        state.lineTension = 1.0;
        state.gangplankProgress = 1.0;
        const result = capturePrizeVessel(vessel, 'surrendered');
        return { ok: true, mode: 'surrendered', ...result };
      }
      return { ok: true, mode: 'surrendered', phase: state.boardingPhase, vessel };
    }

    // Active boarding combat
    state.boardingPhase = 'grappling';
    boat.boardingActive = true;
    tb.boardingActive = true;
    assignCrewToRailAction(state.company, boat, 'boarding', state.mooringSide, { isAttacker: true });
    const targetComp = getVesselCompany(vessel);
    if (targetComp) {
      const oppSide = state.mooringSide === 'port' ? 'starboard' : 'port';
      assignCrewToRailAction(targetComp, tb, 'boarding', oppSide, { isAttacker: false });
    }

    const atk = computeBoardingStrength({ boat, company: state.company });
    const def = computeBoardingStrength(vessel);
    state.statusText = `Grappling ${tb.shipName || tb.name || 'enemy vessel'} to board & fight! Crew strength ${atk.effectiveStrength.toFixed(1)} (morale ${Math.round(atk.morale * 100)}%) vs ${def.effectiveStrength.toFixed(1)} (morale ${Math.round(def.morale * 100)}%).`;
    logCombat(state.statusText);

    if (immediateResolve) {
      state.mooringPhase = 'grappled';
      state.lineProgress = 1.0;
      state.lineTension = 1.0;
      state.gangplankProgress = 1.0;
      state.boardingPhase = 'boarding-melee';
      for (let i = 0; i < 16 && state.boardingPhase === 'boarding-melee'; i++) {
        stepBoardingCombatRound();
      }
      return {
        ok: true,
        mode: 'fight',
        phase: state.boardingPhase,
        outcome: state.lastOutcome,
        vessel,
      };
    }

    return { ok: true, mode: 'fight', phase: state.boardingPhase, vessel };
  }

  // The hands a company shows on deck, by how they stand: fit, hurt, or down.
  const musterRoster = (sailors) => {
    let able = 0, wounded = 0, fallen = 0;
    for (const s of sailors) {
      if (s.casualtyState === 'fallen' || s.wounded === 'incapacitated' || (s.health ?? 1) <= 0.18) fallen++;
      else if (s.casualtyState === 'wounded' || s.wounded === 'wounded' || (s.health ?? 1) < 0.72) wounded++;
      else able++;
    }
    return { able, wounded, fallen };
  };
  function stepCrewCasualtiesAndMorale(boatObj, companyObj, casualtyPoints, moraleDrop) {
    const sailors = companyObj?.crew ?? companyObj?.sailors ?? [];
    const before = musterRoster(sailors);
    let remaining = casualtyPoints;
    for (const s of sailors) {
      if (remaining <= 0.01) break;
      if (s.casualtyState === 'fallen' || s.wounded === 'incapacitated') continue;
      const currentHealth = s.health ?? 1.0;
      const hit = Math.min(currentHealth, remaining * 0.42);
      s.health = Math.max(0.05, currentHealth - hit);
      remaining -= hit * 2.0;
      if (s.health <= 0.18) {
        s.wounded = 'incapacitated';
        s.casualtyState = 'fallen';
        s.woundSeverity = 1.0;
        s.scorchAmount = Math.min(1, (s.scorchAmount ?? 0) + 0.25);
        s.collapseYaw = s.yaw ?? 0;
        s.fallDir = ((s.crewIndex ?? 0) % 2 === 0) ? 1 : -1;
      } else if (s.health < 0.72) {
        s.wounded = 'wounded';
        s.casualtyState = 'wounded';
        s.woundSeverity = Math.max(0.45, 1 - s.health);
        s.scorchAmount = Math.min(1, (s.scorchAmount ?? 0) + 0.12);
      }
    }

    if (companyObj) {
      companyObj.morale = bdClamp((companyObj.morale ?? 0.9) - moraleDrop, 0.05, 1.0);
    }
    const dmg = boatObj?.damage;
    if (dmg) {
      dmg.battleMorale = bdClamp((dmg.battleMorale ?? 0.9) - moraleDrop, 0.05, 1.0);
      const cas = dmg.crewCasualties ?? dmg.crew;
      if (cas) {
        let fitOnDeck = null;
        if (sailors.length > 0) {
          // The muster book counts every hand aboard: those lost to the guns before this fight, pressed men and
          // new hires as well as the company on deck. So this round's losses come off it; the deck does not replace it.
          const after = musterRoster(sailors), fell = Math.max(0, after.fallen - before.fallen);
          cas.able = Math.max(0, (cas.able ?? after.able) - Math.max(0, before.able - after.able));
          cas.wounded = Math.max(0, (cas.wounded ?? 0) + after.wounded - before.wounded);
          cas.incapacitated = (cas.incapacitated ?? 0) + fell;
          cas.killed = (cas.killed ?? 0) + fell;
          fitOnDeck = after.able;
        } else {
          const woundCount = Math.min(cas.able ?? 0, Math.max(0, Math.round(casualtyPoints * 0.85)));
          cas.able = Math.max(0, (cas.able ?? 10) - woundCount);
          cas.wounded = (cas.wounded ?? 0) + Math.ceil(woundCount * 0.65);
          const fallenDelta = Math.floor(woundCount * 0.35);
          cas.incapacitated = (cas.incapacitated ?? 0) + fallenDelta;
          cas.killed = (cas.killed ?? 0) + fallenDelta;
        }
        cas.battleMorale = dmg.battleMorale;
        // A beaten crew strikes. Our own colors come down only by the captain's order: a lost melee drives the
        // boarders back to their own deck, it does not surrender the ship behind the player's back.
        if (!boatObj.isPlayerVessel && (dmg.battleMorale <= 0.18 || (fitOnDeck ?? cas.able) <= 1)) {
          cas.surrendered = true;
          dmg.surrendered = true;
        }
      }
    }
  }

  function setBoardingOrder(order) {
    const valid = ['press', 'hold', 'rake', 'quarter'];
    const next = valid.includes(order) ? order : 'press';
    state.boardingOrder = next;
    const labels = {
      press: 'Press the Deck — all hands charge forward!',
      hold: 'Hold the Bulwarks — guard ranks and wear them down.',
      rake: 'Swivel & Grape Rake — sweep their waist with close fire!',
      quarter: 'Offer Quarter — hail them to strike their colours.',
    };
    if (state.boardingPhase === 'boarding-melee') {
      logCombat(`Order given: ${labels[next]}`);
      if (next === 'quarter') demandQuarter();
    }
    return next;
  }

  function demandQuarter() {
    if (state.boardingPhase !== 'boarding-melee' || !state.targetVessel?.boat) return { ok: false, reason: 'Not in melee' };
    const vessel = state.targetVessel;
    const targetComp = getVesselCompany(vessel);
    const atk = computeBoardingStrength({ boat, company: state.company });
    const def = computeBoardingStrength(vessel, targetComp);
    const mateMul = 1 + Math.max(0, Math.min(0.25, Number(getCombatBonus()) || 0));
    if (def.morale <= 0.45 || atk.effectiveStrength * mateMul >= def.effectiveStrength * 1.5) {
      logCombat(`${vessel.boat.shipName || vessel.boat.name || 'Enemy'} accepts quarter and strikes her colours!`);
      capturePrizeVessel(vessel, 'surrendered');
      return { ok: true, surrendered: true };
    }
    logCombat('They refuse quarter and fight on!');
    return { ok: true, surrendered: false };
  }

  function cutGrapples() {
    if (state.boardingPhase !== 'boarding-melee' && state.mooringTargetKind !== 'vessel') {
      return { ok: false, reason: 'Not grappled' };
    }
    const vessel = state.targetVessel;
    const targetComp = vessel ? getVesselCompany(vessel) : null;
    if (state.boardingPhase === 'boarding-melee') {
      state.boardingPhase = 'repulsed';
      releaseCrewRailAction(state.company, boat);
      if (targetComp && vessel?.boat) releaseCrewRailAction(targetComp, vessel.boat);
      logCombat('Grapples cut! Boarding party falls back across the bulwarks.');
      emit('boarding-disengaged', { vessel });
    }
    return castOff();
  }

  function stepBoardingCombatRound() {
    const vessel = state.targetVessel;
    if (!vessel?.boat) {
      state.boardingPhase = 'none';
      return;
    }
    const tb = vessel.boat;
    const targetComp = getVesselCompany(vessel);
    state.combatRounds++;

    const atk = computeBoardingStrength({ boat, company: state.company });
    const def = computeBoardingStrength(vessel, targetComp);
    const mateBonus = Math.max(0, Math.min(0.25, Number(getCombatBonus()) || 0));
    const order = state.boardingOrder || 'press';
    let atkMul = 1 + mateBonus;
    let defCasMul = 1;
    let atkCasMul = 1;
    let defMoraleMul = 1;
    let orderTag = '';
    if (order === 'press') {
      atkMul *= 1.18;
      atkCasMul = 1.15;
      orderTag = ' [Press]';
    } else if (order === 'hold') {
      atkMul *= 0.85;
      atkCasMul = 0.62;
      defMoraleMul = 1.12;
      orderTag = ' [Hold]';
    } else if (order === 'rake') {
      const mag = boat.magazine;
      const hasRakeAmmo = mag && !mag.exploded && mag.powderKg >= 1.5 && ((mag.rounds?.grape ?? 0) > 0 || (mag.rounds?.round ?? 0) > 0);
      if (hasRakeAmmo) {
        mag.powderKg = +Math.max(0, mag.powderKg - 1.5).toFixed(2);
        mag.powderFraction = mag.initialPowderKg > 0 ? +(mag.powderKg / mag.initialPowderKg).toFixed(4) : 0;
        if ((mag.rounds?.grape ?? 0) > 0) mag.rounds.grape--;
        else if ((mag.rounds?.round ?? 0) > 0) mag.rounds.round--;
        defCasMul = 1.38;
        defMoraleMul = 1.48;
        atkCasMul = 0.90;
        orderTag = ' [Swivel Rake]';
      } else {
        orderTag = ' [No grape/powder]';
      }
    } else if (order === 'quarter') {
      if (def.morale <= 0.45 || atk.effectiveStrength * atkMul >= def.effectiveStrength * 1.5) {
        capturePrizeVessel(vessel, 'surrendered');
        return;
      }
      atkCasMul = 0.80;
      defCasMul = 0.85;
      defMoraleMul = 1.25;
      orderTag = ' [Quarter]';
    }

    const effAtk = atk.effectiveStrength * atkMul;
    const ratio = effAtk / Math.max(0.5, def.effectiveStrength);
    const invRatio = def.effectiveStrength / Math.max(0.5, effAtk);

    // Damage and morale shock inflicted by each crew on the other
    const defCasualties = bdClamp(0.85 * Math.pow(ratio, 0.85) * defCasMul, 0.25, 4.0);
    const atkCasualties = bdClamp(0.65 * Math.pow(invRatio, 0.85) * atkCasMul, 0.10, 2.8);
    const defMoraleDrop = bdClamp(0.11 * ratio * defMoraleMul, 0.04, 0.36);
    const atkMoraleDrop = bdClamp(0.07 * invRatio * atkCasMul, 0.02, 0.22);

    stepCrewCasualtiesAndMorale(tb, targetComp, defCasualties, defMoraleDrop);
    stepCrewCasualtiesAndMorale(boat, state.company, atkCasualties, atkMoraleDrop);

    const atkAfter = computeBoardingStrength({ boat, company: state.company });
    const defAfter = computeBoardingStrength(vessel, targetComp);

    state.statusText = `Boarding round ${state.combatRounds}${orderTag}: Our crew ${atkAfter.able} able (${Math.round(atkAfter.morale * 100)}% morale, str ${atkAfter.effectiveStrength.toFixed(1)}) vs ${tb.shipName || tb.name || 'Enemy'} ${defAfter.able} able (${Math.round(defAfter.morale * 100)}% morale, str ${defAfter.effectiveStrength.toFixed(1)})`;
    logCombat(state.statusText);

    // Check victory / defeat conditions based on morale and remaining strength
    const defenderBroken =
      defAfter.morale <= 0.20 ||
      defAfter.able <= 1 ||
      (state.combatRounds >= 3 && atkAfter.effectiveStrength >= defAfter.effectiveStrength * 1.45) ||
      (state.combatRounds >= 6 && atkAfter.effectiveStrength >= defAfter.effectiveStrength);

    const attackerBroken =
      !defenderBroken && (
        atkAfter.morale <= 0.16 ||
        atkAfter.able <= 1 ||
        (state.combatRounds >= 4 && defAfter.effectiveStrength >= atkAfter.effectiveStrength * 1.55)
      );

    if (defenderBroken) {
      capturePrizeVessel(vessel, 'boarded-and-fought');
    } else if (attackerBroken) {
      state.boardingPhase = 'repulsed';
      releaseCrewRailAction(state.company, boat);
      if (targetComp) releaseCrewRailAction(targetComp, tb);
      state.lastOutcome = {
        outcome: 'repulsed',
        vessel,
        attacker: atkAfter,
        defender: defAfter,
      };
      state.statusText = `Boarding party driven back from ${tb.shipName || tb.name || 'enemy vessel'}! Lines cut; regrouping on deck.`;
      logCombat(state.statusText);
      emit('boarding-repulsed', state.lastOutcome);
      // Driven back, the boarders cut the grapples: the hulls must not stay lashed with the fight lost.
      castOff();
    }
  }

  // Cast off all mooring / grappling lines and retract gangplanks
  function castOff() {
    if (state.mooringPhase === 'clear' && state.boardingPhase === 'none') {
      return { ok: false, reason: 'Already clear of all lines' };
    }
    const prevTarget = state.mooringTargetKind === 'pier'
      ? (state.pier?.label || 'pier')
      : (state.targetVessel?.boat?.shipName || state.targetVessel?.boat?.name || 'vessel');
    state.mooringPhase = 'casting-off';
    state.boardingPhase = 'none';
    state.boardingMode = null;
    state.phaseTimer = 0;
    // Immediately release line tension and mooring restraint so inward hauling stops on this exact frame!
    state.lineTension = 0;
    boat.mooringForce = null;
    boat.mooringRestraint = 0;
    boat.mooringSide = null;
    boat.boardingActive = false;
    boat.mooringActive = true;
    if (state.targetVessel?.boat) {
      state.targetVessel.boat.mooringRestraint = 0;
      state.targetVessel.boat.boardingActive = false;
      state.targetVessel.boat.mooringActive = false;
    }
    assignCrewToRailAction(state.company, boat, 'mooring', state.mooringSide);

    // Cancel any inward hauling velocity and impart a smooth lateral shove-off velocity
    // away from the pier/ship (negative lateralSpeed = moving away along -pierNormal).
    const { rightX, rightZ } = boatBasis(boat);
    const sideSign = state.mooringSide === 'port' ? -1 : 1;
    const awaySign = -sideSign;
    if (!state.pierNormalX && !state.pierNormalZ) {
      state.pierNormalX = rightX * sideSign;
      state.pierNormalZ = rightZ * sideSign;
    }
    const lateralShoveSpeed = 0.85;
    state.lateralSpeed = -lateralShoveSpeed;
    state.haulVx = -state.pierNormalX * lateralShoveSpeed;
    state.haulVz = -state.pierNormalZ * lateralShoveSpeed;
    boat.leewayVelocity = awaySign * 0.55;
    boat.surgeVelocity = Math.max(boat.surgeVelocity ?? 0, 0.55);
    boat.u = boat.surgeVelocity;
    boat.v = boat.leewayVelocity;

    state.statusText = `Casting off bow & stern lines from ${prevTarget}…`;
    emit('cast-off-start', { target: prevTarget });
    return { ok: true, target: prevTarget };
  }

  function findNearestBoardableVessel(maxDist = 260) {
    const vessels = state.getAdditionalVessels() ?? [];
    let best = null;
    let bestD = maxDist;
    for (const v of vessels) {
      if (!v?.boat || v.boat.damage?.sunk) continue;
      const d = Math.hypot((v.boat.x ?? 0) - (boat.x ?? 0), (v.boat.z ?? 0) - (boat.z ?? 0));
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  }

  function moveBoatSmooth(dx, dz) {
    if (!Number.isFinite(dx) || !Number.isFinite(dz)) return;
    if (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6) return;
    const prevX = boat.x ?? 0;
    const prevZ = boat.z ?? 0;
    boat.x = prevX + dx;
    boat.z = prevZ + dz;
    if (state.terrain && typeof state.terrain.constrain === 'function') {
      const blocked = state.terrain.constrain(boat, prevX, prevZ);
      if (blocked) {
        state.lateralSpeed = 0;
        state.lateralGap = 0;
        state.haulVx = 0;
        state.haulVz = 0;
      }
    }
  }

  function applyMooringPhysics(dt) {
    if (state.mooringPhase === 'casting-off') {
      boat.mooringRestraint = 0;
      boat.mooringForce = null;
      if (state.targetVessel?.boat) state.targetVessel.boat.mooringRestraint = 0;
      // Smoothly glide away from the pier/ship along -pierNormal with exponential water drag
      const drag = Math.exp(-dt * 1.65);
      state.lateralSpeed = Math.min(0, (state.lateralSpeed ?? -0.85) * drag);
      const stepAway = -state.lateralSpeed * dt; // > 0
      state.lateralGap = (state.lateralGap ?? 0) + stepAway;
      const awayX = -state.pierNormalX * stepAway;
      const awayZ = -state.pierNormalZ * stepAway;
      state.haulVx = -state.pierNormalX * Math.abs(state.lateralSpeed);
      state.haulVz = -state.pierNormalZ * Math.abs(state.lateralSpeed);
      moveBoatSmooth(awayX, awayZ);
      // Prevent wind leeway from pushing the ship back toward the pier while casting off
      const sideSign = state.mooringSide === 'port' ? -1 : 1;
      if (Number.isFinite(boat.leewayVelocity) && boat.leewayVelocity * sideSign > 0) {
        boat.leewayVelocity = 0;
      }
      return;
    }

    if (
      state.mooringPhase !== 'throwing-lines' &&
      state.mooringPhase !== 'making-fast' &&
      state.mooringPhase !== 'moored' &&
      state.mooringPhase !== 'grappled'
    ) {
      boat.mooringRestraint = 0;
      if (state.targetVessel?.boat) state.targetVessel.boat.mooringRestraint = 0;
      state.lateralSpeed = 0;
      state.haulVx = 0;
      state.haulVz = 0;
      boat.mooringForce = null;
      return;
    }

    // Smoothly ramp mooring restraint so sail/wave drift checks gently without fighting the lines
    const rawTension = bdClamp(state.lineTension, 0, 1);
    const smoothTension = rawTension * rawTension * (3 - 2 * rawTension);
    const restraint = state.mooringPhase === 'throwing-lines'
      ? 0.35 * bdClamp(state.lineProgress, 0, 1)
      : 0.35 + 0.65 * smoothTension;
    boat.mooringRestraint = restraint;
    if (state.mooringTargetKind === 'vessel' && state.targetVessel?.boat) {
      state.targetVessel.boat.mooringRestraint = restraint;
    }

    const velDecay = Math.exp(-dt * 4.5 * restraint);
    if (Number.isFinite(boat.surgeVelocity)) boat.surgeVelocity *= velDecay;
    if (Number.isFinite(boat.leewayVelocity)) boat.leewayVelocity *= velDecay;
    if (Number.isFinite(boat.yawRate)) boat.yawRate *= velDecay;
    if (Number.isFinite(boat.u)) boat.u *= velDecay;
    if (Number.isFinite(boat.v)) boat.v *= velDecay;

    const haulEffort = state.mooringPhase === 'throwing-lines'
      ? 0.0
      : smoothTension;
    if (haulEffort <= 0.005) {
      state.lateralSpeed = 0;
      boat.mooringForce = null;
      return;
    }

    if (state.mooringTargetKind === 'pier' && state.pier) {
      // Continuously track live clearance to the pier face so non-immediate Dock from 20-36 m offshore
      // finishes warping the hull snug alongside the bollards instead of freezing 30 m out with stretched ropes.
      const halfBeam = Math.max(1.8, (boat.beam ?? 3.6) * 0.5);
      const fenderGap = halfBeam + 1.35;
      let gap = Math.max(0, state.lateralGap ?? 0);
      if (gap > 0.05 && typeof state.pier.closestPoint === 'function') {
        const cp = state.pier.closestPoint(boat.x ?? 0, boat.z ?? 0);
        const dxp = cp.x - (boat.x ?? 0), dzp = cp.z - (boat.z ?? 0);
        const liveDist = Math.hypot(dxp, dzp);
        if (liveDist > 0.25) {
          state.pierNormalX = dxp / liveDist;
          state.pierNormalZ = dzp / liveDist;
        }
        gap = Math.max(0, liveDist - fenderGap);
        state.lateralGap = gap;
      }
      if (gap > 0.15) {
        // First-order smoothed capstan warping toward the pier face (capped <= 1.45 m/s so each frame stays smooth
        // and non-jerky while reliably closing a 25-35 m harbour line haul all the way alongside the quay).
        const targetSpeed = Math.min(1.45, Math.max(0.45, gap * 0.85)) * haulEffort;
        state.lateralSpeed = Math.max(0, state.lateralSpeed ?? 0);
        state.lateralSpeed += (targetSpeed - state.lateralSpeed) * Math.min(1, dt * 4.2);
        const stepLat = Math.min(gap, state.lateralSpeed * dt);
        const nx = (boat.x ?? 0) + state.pierNormalX * stepLat;
        const nz = (boat.z ?? 0) + state.pierNormalZ * stepLat;
        const draft = boat.hydrodynamics?.draft ?? 2.1;
        const minSafeBed = -(draft + 0.30);
        const bedTooShoal = state.terrain && typeof state.terrain.height === 'function'
          && (() => { const b = state.terrain.height(nx, nz); return Number.isFinite(b) && b > minSafeBed; })();
        if (bedTooShoal) {
          state.lateralGap = 0;
          state.lateralSpeed = 0;
          state.haulVx = 0;
          state.haulVz = 0;
          state.lines = buildLineDescriptorsForPier(boat, state.pier, state.mooringSide);
        } else {
          state.lateralGap = Math.max(0, gap - stepLat);
          state.haulVx = state.pierNormalX * state.lateralSpeed;
          state.haulVz = state.pierNormalZ * state.lateralSpeed;
          moveBoatSmooth(state.pierNormalX * stepLat, state.pierNormalZ * stepLat);
          if (state.lateralGap <= 0.15) {
            state.lateralGap = 0;
            state.lines = buildLineDescriptorsForPier(boat, state.pier, state.mooringSide);
          }
        }
        // Gently ease heading parallel to the pier face while warping in.
        if (Number.isFinite(state.berthHeading) && Number.isFinite(boat.heading)) {
          const hDiff = ((state.berthHeading - boat.heading + 540) % 360) - 180;
          if (Math.abs(hDiff) > 0.25 && Math.abs(hDiff) <= 65) {
            boat.heading = (boat.heading + bdClamp(hDiff * Math.min(1, dt * 1.4), -18 * dt, 18 * dt) + 360) % 360;
          }
        }
      } else {
        // Hold firmly alongside berth with zero creeping drift once snug and fast.
        state.lateralGap = 0;
        state.lateralSpeed = 0;
        state.haulVx = 0;
        state.haulVz = 0;
        if (state.mooringPhase === 'moored') {
          boat.surgeVelocity = 0;
          boat.leewayVelocity = 0;
          boat.yawRate = 0;
          boat.u = 0;
          boat.v = 0;
        }
      }
    } else if (state.mooringTargetKind === 'vessel' && state.targetVessel?.boat) {
      const tb = state.targetVessel.boat;
      const gap = Math.max(0, state.lateralGap ?? 0);
      if (gap > 0.002) {
        const targetSpeed = Math.min(1.25, gap * 0.9) * haulEffort;
        state.lateralSpeed = Math.max(0, state.lateralSpeed ?? 0);
        state.lateralSpeed += (targetSpeed - state.lateralSpeed) * Math.min(1, dt * 4.5);
        const stepLat = Math.min(gap, state.lateralSpeed * dt);
        state.lateralGap = Math.max(0, gap - stepLat);
        state.haulVx = state.pierNormalX * state.lateralSpeed;
        state.haulVz = state.pierNormalZ * state.lateralSpeed;
        // Both hulls draw smoothly toward each other (35% player ship, 65% target ship)
        moveBoatSmooth(state.pierNormalX * stepLat * 0.35, state.pierNormalZ * stepLat * 0.35);
        tb.x = (tb.x ?? 0) - state.pierNormalX * stepLat * 0.65;
        tb.z = (tb.z ?? 0) - state.pierNormalZ * stepLat * 0.65;
      } else {
        state.lateralSpeed = 0;
        state.haulVx = 0;
        state.haulVz = 0;
      }
      if (Number.isFinite(tb.surgeVelocity)) tb.surgeVelocity *= velDecay;
      if (Number.isFinite(tb.leewayVelocity)) tb.leewayVelocity *= velDecay;
      if (Number.isFinite(tb.u)) tb.u *= velDecay;
      if (Number.isFinite(tb.v)) tb.v *= velDecay;
    }
  }

  function stepBoardingPartyMovement(dt) {
    if (
      state.mooringTargetKind !== 'vessel' ||
      !state.targetVessel?.boat ||
      !state.lines?.length
    ) {
      return;
    }
    const tb = state.targetVessel.boat;
    const gp = bdClamp(state.gangplankProgress ?? 0, 0, 1);
    if (gp < 0.65) return;

    const sailors = state.company?.crew ?? state.company?.sailors ?? [];
    for (const s of sailors) {
      const j = s.job;
      if (!j || j.kind !== 'boarding' || s.casualtyState === 'fallen' || s.wounded === 'incapacitated') continue;
      if (!j.boardingParty) {
        j.crossingGangplank = false;
        j.engagedMelee = state.boardingPhase === 'boarding-melee';
        continue;
      }
      const line = state.lines[j.plankIndex ?? 1] ?? state.lines[1];
      if (!line || !line.targetLocal) continue;

      const slotDelay = (j.partySlot ?? 0) * 0.28;
      const elapsed = Math.max(0, (state.boardingTimer ?? 0) - slotDelay);
      const targetCross = state.boardingPhase === 'boarding-melee' || state.boardingPhase === 'capturing-surrendered'
        ? Math.min(1.32, elapsed * 0.62)
        : 0;
      const prevCross = j.crossProgress ?? 0;
      const nextCross = prevCross + (targetCross - prevCross) * Math.min(1, dt * 3.8);
      j.crossProgress = nextCross;
      j.crossingGangplank = Math.abs(targetCross - nextCross) > 0.04 && nextCross > 0.02 && nextCross < 1.24;
      j.engagedMelee = nextCross >= 0.92;

      const startW = boatWorldPoint(boat, line.shipLocal[0], line.shipLocal[1] + 0.06, line.shipLocal[2]);
      const endW = boatWorldPoint(tb, line.targetLocal[0], line.targetLocal[1] + 0.06, line.targetLocal[2]);
      const plankBridge = Math.min(1.0, nextCross);
      let wx = startW[0] + (endW[0] - startW[0]) * plankBridge;
      let wy = startW[1] + (endW[1] - startW[1]) * plankBridge;
      let wz = startW[2] + (endW[2] - startW[2]) * plankBridge;

      if (nextCross > 1.0) {
        // Step off the gangplank onto the enemy ship's waist deck and duel hand-to-hand
        const intoDeck = (nextCross - 1.0) / 0.32;
        const slot = j.partySlot ?? 0;
        const spreadZ = ((slot % 3) - 1) * 0.72 + (j.plankIndex === 1 ? 1.05 : -1.05);
        const lunge = 0.24 * Math.sin((state.boardingTimer ?? 0) * 3.6 + slot * 1.3);
        const enemySideSign = Math.sign(line.targetLocal[0]) || -1;
        const enemyDeckX = line.targetLocal[0] - enemySideSign * (0.58 * intoDeck + lunge);
        const enemyDeckY = modelDeck(tb, spreadZ);
        const enemyPtW = boatWorldPoint(tb, enemyDeckX, enemyDeckY, spreadZ);
        wx = endW[0] + (enemyPtW[0] - endW[0]) * Math.min(1, intoDeck);
        wy = endW[1] + (enemyPtW[1] - endW[1]) * Math.min(1, intoDeck);
        wz = endW[2] + (enemyPtW[2] - endW[2]) * Math.min(1, intoDeck);
      }

      const designPt = worldToCrewDesign(boat, wx, wy, wz);
      j.position = designPt;
      s.x = designPt[0];
      s.z = designPt[2];
      const sideSign = j.sideSign ?? (j.side === 'port' ? -1 : 1);
      const yawSwing = j.engagedMelee ? 0.28 * Math.sin((state.boardingTimer ?? 0) * 2.9 + (j.partySlot ?? 0)) : 0;
      j.combatYaw = sideSign * Math.PI * 0.5 + yawSwing;
    }

    // Position enemy defenders on their deck facing our boarding party at the gangplanks
    const targetComp = getVesselCompany(state.targetVessel);
    const enemySailors = targetComp?.crew ?? targetComp?.sailors ?? [];
    let defIdx = 0;
    for (const es of enemySailors) {
      const ej = es.job;
      if (!ej || ej.kind !== 'boarding' || es.casualtyState === 'fallen' || es.wounded === 'incapacitated') continue;
      const sideSign = ej.sideSign ?? (ej.side === 'port' ? -1 : 1);
      const baseZ = ((defIdx % 4) - 1.5) * 0.95;
      const hb = Math.max(0.55, modelDeckWidth(tb, baseZ) - 0.58);
      const parryShift = 0.22 * Math.sin((state.boardingTimer ?? 0) * 3.6 + defIdx * 1.3 + Math.PI);
      const ex = sideSign * Math.max(0.18, hb - 0.35 + parryShift);
      const ey = modelDeck(tb, baseZ);
      ej.position = [ex, ey, baseZ];
      es.x = ex;
      es.z = baseZ;
      ej.engagedMelee = true;
      ej.combatYaw = sideSign * Math.PI * 0.5 + 0.22 * Math.cos((state.boardingTimer ?? 0) * 2.7 + defIdx);
      defIdx++;
    }
  }

  function step(dt) {
    if (!(dt > 0)) return;
    state.phaseTimer += dt;

    if (state.boardingPhase === 'approaching') {
      const lost = boardingApproachLost();
      if (lost) {
        abandonBoardingApproach(lost);
      } else {
        const tb = state.targetVessel.boat;
        const dist = Math.hypot((tb.x ?? 0) - (boat.x ?? 0), (tb.z ?? 0) - (boat.z ?? 0));
        const maxGrappleDist = MOORING_SHIP_REACH_M + ((boat.beam ?? 4.8) + (tb.beam ?? 4.8)) * 0.5;
        if (dist <= maxGrappleDist) {
          boardVessel(state.targetVessel);
        } else {
          // The party waits only while the range is still closing.
          if (dist < state.approachBestM - 1) {
            state.approachBestM = dist;
            state.approachStallS = 0;
          } else {
            state.approachStallS += dt;
          }
          if (state.approachStallS >= BOARDING_APPROACH_STALL_S) {
            abandonBoardingApproach(`${tb.shipName || tb.name || 'the chase'} is holding her distance`);
          } else {
            state.statusText = `Closing to board ${tb.shipName || tb.name || 'target vessel'} — ${Math.round(dist)} m away (close within ${Math.round(MOORING_SHIP_REACH_M)} m alongside to throw grappling hooks)…`;
          }
        }
      }
    }

    if (state.mooringPhase === 'throwing-lines') {
      state.lineProgress = bdClamp(state.lineProgress + dt * 0.65, 0, 1);
      if (state.lineProgress >= 1.0) {
        state.mooringPhase = 'making-fast';
        state.phaseTimer = 0;
        state.statusText = state.mooringTargetKind === 'pier'
          ? `Lines over the bollards on ${state.pier?.label || 'pier'} — hauling taut & making fast…`
          : `Grappling hooks fast on ${state.targetVessel?.boat?.name || 'vessel'} — hauling bulwarks alongside…`;
        emit('making-fast', { pier: state.pier, vessel: state.targetVessel });
      }
    } else if (state.mooringPhase === 'making-fast') {
      state.lineTension = bdClamp(state.lineTension + dt * 0.85, 0, 1);
      if (state.mooringTargetKind === 'vessel') {
        state.gangplankProgress = bdClamp(state.gangplankProgress + dt * 0.75, 0, 1);
      }
      if (state.lineTension >= 1.0) {
        state.mooringPhase = state.mooringTargetKind === 'pier' ? 'moored' : 'grappled';
        state.phaseTimer = 0;
        if (state.mooringPhase === 'moored') {
          if (state.pier) state.lines = buildLineDescriptorsForPier(boat, state.pier, state.mooringSide);
          releaseCrewRailAction(state.company, boat);
          state.statusText = `Moored fast alongside ${state.pier?.label || 'pier'} (${state.mooringSide} side). Ready to cast off.`;
          emit('dock-complete', { pier: state.pier });
        } else {
          state.gangplankProgress = 1.0;
          if (state.boardingPhase === 'capturing-surrendered' && state.targetVessel) {
            capturePrizeVessel(state.targetVessel, 'surrendered');
          } else if (state.boardingPhase === 'grappling') {
            state.boardingPhase = 'boarding-melee';
            state.combatRoundTimer = 0;
            state.statusText = `Gangplanks down! Boarding party charging across onto ${state.targetVessel?.boat?.name || 'enemy vessel'}!`;
          } else {
            releaseCrewRailAction(state.company, boat);
            state.statusText = `Grappled alongside ${state.targetVessel?.boat?.name || 'vessel'}. Lines & gangplanks fast.`;
          }
        }
      }
    } else if (state.mooringPhase === 'casting-off') {
      state.gangplankProgress = bdClamp(state.gangplankProgress - dt * 1.6, 0, 1);
      state.lineTension = 0;
      state.lineProgress = bdClamp(state.lineProgress - dt * 1.15, 0, 1);
      if (state.lineProgress <= 0.01) {
        state.mooringPhase = 'clear';
        state.mooringTargetKind = null;
        state.pier = null;
        state.berthX = null;
        state.berthZ = null;
        state.haulVx = 0;
        state.haulVz = 0;
        state.targetVessel = null;
        state.lines = [];
        state.lineProgress = 0;
        state.lineTension = 0;
        state.gangplankProgress = 0;
        releaseCrewRailAction(state.company, boat);
        state.statusText = 'All lines cast off and coiled aboard · Making way';
        emit('cast-off-complete', {});
      }
    }

    if (state.boardingPhase === 'boarding-melee') {
      state.boardingTimer += dt;
      state.combatRoundTimer += dt;
      stepBoardingPartyMovement(dt);
      if (state.combatRoundTimer >= 1.35) {
        state.combatRoundTimer = 0;
        stepBoardingCombatRound();
      }
    } else if (state.boardingPhase === 'capturing-surrendered' && state.gangplankProgress > 0.65) {
      state.boardingTimer += dt;
      stepBoardingPartyMovement(dt);
    }

    applyMooringPhysics(dt);
  }

  return {
    state,
    dockAtPier,
    throwLines,
    lineTarget,
    grappleShip,
    boardVessel,
    setBoardingOrder,
    demandQuarter,
    cutGrapples,
    capturePrizeVessel,
    resolvePrizeDisposition,
    castOff,
    step,
    findNearestBoardableVessel,
    computePlayerStrength: () => {
      const base = computeBoardingStrength({ boat, company: state.company });
      const mateBonus = Math.max(0, Math.min(0.25, Number(getCombatBonus?.()) || 0));
      return {
        ...base,
        mateBonus,
        effectiveStrength: +(base.effectiveStrength * (1 + mateBonus)).toFixed(2),
      };
    },
  };
}

// Her mooring as the compact state her detail pass (js/vessel-detail.js writeVesselDetailState) runs her lines and
// gangplanks from, or null when she lies to nothing: how far the lines are thrown or cast off and how taut, how far
// the gangplanks are run out, her side, and where each line lands (on the pier in world metres, or at the other
// vessel's rail in her design units, with `target` the vessel).
export function mooringLinesState(stateOrController) {
  const state = stateOrController?.state ?? stateOrController;
  if (!state || state.mooringPhase === 'clear' || !state.lines?.length) return null;
  const target = state.mooringTargetKind === 'vessel' ? state.targetVessel?.boat ?? null : null;
  const far = state.lines.map((line) => (target ? line.targetLocal : line.pierWorld));
  if (far.some((p) => !p)) return null;
  return {
    lines: Math.min(4, state.lines.length),
    vessel: !!target,
    side: Math.sign(state.lines[0].shipLocal[0]) || 1,
    progress: bdClamp(state.lineProgress ?? 0, 0, 1),
    tension: bdClamp(state.lineTension ?? 0, 0, 1),
    castingOff: state.mooringPhase === 'casting-off',
    gangplank: bdClamp(state.gangplankProgress ?? 0, 0, 1),
    far,
    target,
  };
}
