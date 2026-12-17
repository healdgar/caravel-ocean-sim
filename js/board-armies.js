// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Live 3D GPU-driven field armies, standing royal/noble household hosts, siege lines, and marching columns
// from Castle & Commons (`W.armies`, exposed via `boardLife.armies()`). Every rendered commander and soldier
// is drawn through the One Continuum on the GPU with zero fake scenery units: only hosts actually living in `W.armies`
// exist here, carrying real named Castle & Commons souls clickable in `folkCard`. A host is drawn as the people it is
// raised from: a town's host in the `soldier` & `captain` bodies and its house's heraldic livery (`sigilHue`); the host
// of an earthen town of the land's own peoples in their body, dress, skin and hair (js/indigenous-dress.js), unbearded.
import { CREW_ACTOR_FLOATS, indigenousArchetypeForCulture } from './crew.js';
import { CREW_JOINT_COUNT } from './crew-skeleton.js';
import { createCrewClipPipeline, createCrewClipBatch } from './crew-clip-pose.js';
import { packCrewFaceW } from './crew-components.js';
import { DRESS_MASK_SCALE, indigenousDress } from './indigenous-dress.js';
import {
  CREW_CONTINUUM_ORDER_IMPORTANT, createCrewContinuumBatch, loadCrewContinuumBodies, requestCrewContinuumPipelines,
} from './crew-continuum-draw.js';
import { CREW_CONTINUUM_IDENTITY_SHIFT, CREW_CONTINUUM_AGE_SHIFT } from './wgsl/crew-continuum.js';

const MAX_ARMY_SOLDIERS = 256;
const MAX_ARMY_COMMANDERS = 24;
const MAX_SOLDIERS_PER_HOST = 36;
const MAX_GARRISON_SOLDIERS_PER_HOST = 14;
const BOARD_ARMY_SEED_FLOATS = 16;
const MAX_ARMY_WAYPOINTS = 512;
const ARMY_WALK_STRIDE_M = 1.30;
export const BOARD_ARMY_DRILL_CYCLE_S = 36.0;
export const BOARD_ARMY_MODE = Object.freeze({
  WATCH: 0.0,
  SENTRY: 0.5,
  MARCH: 1.0,
  DRILL: 1.5,
  DRILL_OFFICER: 1.75,
  PATROL: 2.0,
});

// GPU compute pass advancing 5 closed-form military behaviors directly in GPU storage buffers with zero per-frame JS
// soldier loops (AGENTS.md rule 2):
//   - mode 2.00: Town Street Patrol Detachment (2-3 man watch squads marching in file along sanitized town streets)
//   - mode 1.75: Parade-Ground Drill Commander (marches flank, beats 1-2 cadence, inspects & returns salutes)
//   - mode 1.50: Parade-Ground 36s Tercio Drill Squad (unison march, Present Arms, Right-Face, Salute, counter-march)
//   - mode 1.00: Active Field March (steady column stride, Shoulder Arms)
//   - mode 0.50: Active Perimeter Watch Sentry (constant-speed linear guard beat with endpoint look-around scans)
//   - mode 0.00: Tight-Space Watch Post (grounded narrow-stance contrapposto, Shoulder Arms)
// Writes foot-locked walk frames (distance / 1.30 m stride) AND live 206-bone drill posture code (4..7) into actor.trousers.w.
export const BOARD_ARMY_STEP_WGSL = /* wgsl */`
struct BoardArmySeed {
  basePosYaw: vec4f, // x: baseX, y: baseY, z: baseZ, w: baseYaw
  motion: vec4f,     // x: scale, y: mode, z: timeOffset, w: walkOffset
  slope: vec4f,      // x: dydx, y: dydz, z: speedOrWalkW, w: runSpanOrStance
  route: vec4f,      // x: wpStart, y: wpCount, z: wpTotalLen, w: fileSlotDist
};
struct ArmyPolySample {
  pos: vec3f,
  yaw: f32,
};
@group(0) @binding(0) var<uniform> armyCfg: vec4f;     // x: simTime, y: idleRate, z: walkRate, w: count
@group(0) @binding(1) var<uniform> armyClipDur: vec4f; // x: idleFrames, y: walkFrames, z: 0, w: 0
@group(0) @binding(2) var<storage, read> armySeeds: array<BoardArmySeed>;
@group(0) @binding(3) var<storage, read_write> armyActors: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> armyClipStates: array<vec4f>;
@group(0) @binding(5) var<storage, read> armyWaypoints: array<vec4f>; // x, y, z, cumDist

fn armyLerpAngle(a: f32, b: f32, u: f32) -> f32 {
  let diff = atan2(sin(b - a), cos(b - a));
  return a + diff * clamp(u, 0.0, 1.0);
}

// Smooth C1 monotonic progress on [0, 1] with quadratic 8% acceleration/braking ramps and dead-steady linear cruise.
fn armyLegProg(uIn: f32) -> vec2f {
  let u = clamp(uIn, 0.0, 1.0);
  let e = 0.08;
  let norm = 1.0 / (1.0 - e);
  if (u <= 0.0) { return vec2f(0.0, 0.0); }
  if (u >= 1.0) { return vec2f(1.0, 0.0); }
  if (u < e) { return vec2f(0.5 * u * u / e * norm, u / e); }
  if (u > 1.0 - e) {
    let r = 1.0 - u;
    return vec2f(1.0 - 0.5 * r * r / e * norm, r / e);
  }
  return vec2f((u - 0.5 * e) * norm, 1.0);
}

fn armySamplePolyline(wpStart: u32, wpCount: u32, dIn: f32) -> ArmyPolySample {
  let maxIdx = arrayLength(&armyWaypoints) - 1u;
  let n = max(wpCount, 2u);
  let i0Base = min(wpStart, maxIdx);
  let iLast = min(wpStart + n - 1u, maxIdx);
  let totalL = max(armyWaypoints[iLast].w, 1e-3);
  let d = clamp(dIn, 0.0, totalL);
  var seg = i0Base;
  for (var k = 0u; k < 31u; k = k + 1u) {
    if (i0Base + k + 1u >= iLast) { break; }
    if (armyWaypoints[i0Base + k + 1u].w >= d) {
      seg = i0Base + k;
      break;
    }
    seg = i0Base + k + 1u;
  }
  let a = armyWaypoints[min(seg, maxIdx)];
  let b = armyWaypoints[min(seg + 1u, iLast)];
  let segLen = max(b.w - a.w, 1e-4);
  let u = clamp((d - a.w) / segLen, 0.0, 1.0);
  let pos = mix(a.xyz, b.xyz, u);
  let tx = b.x - a.x;
  let tz = b.z - a.z;
  let yaw = select(0.0, atan2(tx, tz), tx * tx + tz * tz > 1e-8);
  return ArmyPolySample(pos, yaw);
}

fn armyPolylineHeading(wpStart: u32, wpCount: u32, d: f32, dir: f32) -> f32 {
  let pBack = armySamplePolyline(wpStart, wpCount, d - 0.65 * dir).pos;
  let pAhead = armySamplePolyline(wpStart, wpCount, d + 0.65 * dir).pos;
  let dx = pAhead.x - pBack.x;
  let dz = pAhead.z - pBack.z;
  return select(0.0, atan2(dx, dz), dx * dx + dz * dz > 1e-8);
}

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let count = u32(armyCfg.w);
  if (i >= count || i >= arrayLength(&armySeeds)) { return; }
  let s = armySeeds[i];
  let t = max(0.0, armyCfg.x + s.motion.z);
  let mode = s.motion.y;
  let baseYaw = s.basePosYaw.w;
  let scale = s.motion.x;
  let idleFrames = max(armyClipDur.x, 1.0);
  let walkFrames = max(armyClipDur.y, 1.0);
  let strideM = ${ARMY_WALK_STRIDE_M.toFixed(2)};
  let PI = 3.14159265;
  let HALF_PI = 1.57079633;

  var px = s.basePosYaw.x;
  var py = s.basePosYaw.y;
  var pz = s.basePosYaw.z;
  var yaw = baseYaw;
  var walkW = 0.48;
  var walkF = 0.0;
  var drillCode = 4.0;

  if (mode > 1.875) {
    // Mode 2.0: Town Street Patrol Detachment marching in disciplined file along sanitized street polylines.
    let wpStart = u32(max(0.0, floor(s.route.x + 0.5)));
    let wpCount = max(2u, u32(max(2.0, floor(s.route.y + 0.5))));
    let totalL = max(s.route.z, 8.0);
    let slotDist = clamp(s.route.w, 0.0, max(0.0, totalL - 5.0));
    let usableLen = max(totalL - 4.2, 4.0);
    let speed = max(s.slope.z, 1.12);
    let legDur = usableLen / speed;
    let pauseT = 2.6;
    let halfCyc = legDur + pauseT;
    let fullCyc = 2.0 * halfCyc;
    let cycNum = floor(t / fullCyc);
    let cycT = t - cycNum * fullCyc;

    var curDist = slotDist;
    var legWalkM = 0.0;
    var speedNorm = 0.0;
    var dir = 1.0;
    var lookScan = 0.0;
    var turnBlend = 0.0;

    if (cycT < legDur) {
      let lp = armyLegProg(cycT / legDur);
      curDist = slotDist + lp.x * usableLen;
      legWalkM = lp.x * usableLen;
      speedNorm = lp.y;
      dir = 1.0;
    } else if (cycT < halfCyc) {
      let pt = cycT - legDur;
      curDist = slotDist + usableLen;
      legWalkM = usableLen;
      speedNorm = 0.0;
      dir = 1.0;
      if (pt < pauseT - 0.50) {
        lookScan = sin(pt * 2.15) * 0.28;
      } else {
        turnBlend = smoothstep(pauseT - 0.50, pauseT, pt);
      }
    } else if (cycT < halfCyc + legDur) {
      let lp = armyLegProg((cycT - halfCyc) / legDur);
      curDist = slotDist + (1.0 - lp.x) * usableLen;
      legWalkM = usableLen + lp.x * usableLen;
      speedNorm = lp.y;
      dir = -1.0;
    } else {
      let pt = cycT - (halfCyc + legDur);
      curDist = slotDist;
      legWalkM = 2.0 * usableLen;
      speedNorm = 0.0;
      dir = -1.0;
      if (pt < pauseT - 0.50) {
        lookScan = sin(pt * 2.15) * 0.28;
      } else {
        turnBlend = smoothstep(pauseT - 0.50, pauseT, pt);
      }
    }

    let sample = armySamplePolyline(wpStart, wpCount, curDist);
    px = sample.pos.x;
    py = sample.pos.y;
    pz = sample.pos.z;
    let headNow = armyPolylineHeading(wpStart, wpCount, curDist, dir);
    let headNext = armyPolylineHeading(wpStart, wpCount, curDist, -dir);
    yaw = armyLerpAngle(headNow, headNext, turnBlend) + lookScan;
    let totalWalkM = cycNum * (2.0 * usableLen) + legWalkM;
    let standFrame = select(0.0, walkFrames * 0.49, s.motion.w > 0.5);
    let moveFrame = fract(totalWalkM / strideM + s.motion.w) * walkFrames;
    let mv = smoothstep(0.06, 0.32, speedNorm);
    walkW = mix(0.48, 1.0, mv);
    walkF = mix(standFrame, moveFrame, mv);
    drillCode = 4.0;
  } else if (mode > 1.25) {
    // Modes 1.50 (Drill Squad) & 1.75 (Drill Commander): synchronized 36-second 1550s Tercio Drill on the muster yard.
    let isOfficer = mode > 1.625;
    let drillRun = max(s.slope.w, 5.5);
    let cycDur = 36.0;
    let cycNum = floor(t / cycDur);
    let cyc = t - cycNum * cycDur;
    let fwdX = sin(baseYaw);
    let fwdZ = cos(baseYaw);

    var fwdOff = 0.0;
    var legWalkM = 0.0;
    var speedNorm = 0.0;
    yaw = baseYaw;
    drillCode = 4.0;

    if (cyc < 7.5) {
      // Phase 0: Forward quick-step march in unison.
      let lp = armyLegProg(cyc / 7.5);
      fwdOff = lp.x * drillRun;
      legWalkM = fwdOff;
      speedNorm = lp.y;
      yaw = baseYaw;
      drillCode = select(4.0, 6.0, isOfficer);
    } else if (cyc < 11.5) {
      // Phase 1: Crisp halt & Present Arms (Officer turns inward to inspect & call cadence).
      fwdOff = drillRun;
      legWalkM = drillRun;
      let turnU = smoothstep(7.5, 8.0, cyc);
      yaw = select(baseYaw, baseYaw - HALF_PI * turnU, isOfficer);
      drillCode = select(5.0, 6.0, isOfficer);
    } else if (cyc < 14.5) {
      // Phase 2: Unison Right-Face (+90 deg toward Commander) & dress ranks.
      fwdOff = drillRun;
      legWalkM = drillRun;
      let turnU = smoothstep(11.5, 12.0, cyc);
      yaw = select(baseYaw + HALF_PI * turnU, baseYaw - HALF_PI, isOfficer);
      drillCode = 4.0;
    } else if (cyc < 17.5) {
      // Phase 3: Squad & Commander exchange crisp Military Brow Salutes face-to-face!
      fwdOff = drillRun;
      legWalkM = drillRun;
      yaw = select(baseYaw + HALF_PI, baseYaw - HALF_PI, isOfficer);
      drillCode = select(4.0, 7.0, cyc >= 14.8 && cyc <= 17.2);
    } else if (cyc < 19.5) {
      // Phase 4: Pivot to rear (baseYaw + PI) for counter-march.
      fwdOff = drillRun;
      legWalkM = drillRun;
      let turnU = smoothstep(17.5, 18.2, cyc);
      yaw = select(armyLerpAngle(baseYaw + HALF_PI, baseYaw + PI, turnU), armyLerpAngle(baseYaw - HALF_PI, baseYaw + PI, turnU), isOfficer);
      drillCode = 4.0;
    } else if (cyc < 27.0) {
      // Phase 5: Counter-march back to starting line in lockstep.
      let lp = armyLegProg((cyc - 19.5) / 7.5);
      fwdOff = (1.0 - lp.x) * drillRun;
      legWalkM = drillRun + lp.x * drillRun;
      speedNorm = lp.y;
      yaw = baseYaw + PI;
      drillCode = select(4.0, 6.0, isOfficer);
    } else if (cyc < 31.0) {
      // Phase 6: Halt, About-Face to front & Present Arms!
      fwdOff = 0.0;
      legWalkM = 2.0 * drillRun;
      let turnU = smoothstep(27.0, 27.7, cyc);
      yaw = select(armyLerpAngle(baseYaw + PI, baseYaw, turnU), armyLerpAngle(baseYaw + PI, baseYaw - HALF_PI, turnU), isOfficer);
      let inPresent = cyc >= 27.8;
      drillCode = select(4.0, select(5.0, 6.0, isOfficer), inPresent);
    } else {
      // Phase 7: Order Arms & dress ranks before stepping off again.
      fwdOff = 0.0;
      legWalkM = 2.0 * drillRun;
      let turnU = smoothstep(31.0, 31.7, cyc);
      yaw = select(baseYaw, armyLerpAngle(baseYaw - HALF_PI, baseYaw, turnU), isOfficer);
      drillCode = 4.0;
    }

    let dx = fwdX * fwdOff;
    let dz = fwdZ * fwdOff;
    px = s.basePosYaw.x + dx;
    pz = s.basePosYaw.z + dz;
    py = s.basePosYaw.y + dx * s.slope.x + dz * s.slope.y;
    let totalWalkM = cycNum * (2.0 * drillRun) + legWalkM;
    let mv = smoothstep(0.06, 0.32, speedNorm);
    walkW = mix(0.48, 1.0, mv);
    walkF = mix(0.0, fract(totalWalkM / strideM + s.motion.w) * walkFrames, mv);
  } else if (mode > 0.75) {
    // Mode 1.0: Active Field March (disciplined Shoulder Arms column) or Rout (s.slope.w < 0.0: panicked lateral weave & sprint).
    let isRouting = s.slope.w < -0.5;
    let cy0 = cos(baseYaw);
    let sy0 = sin(baseYaw);
    let stepOff = select(sin(t * 0.16) * 1.6, sin(t * 0.34 + s.motion.z) * 2.8, isRouting);
    let weaveOff = select(0.0, sin(t * 1.15 + s.motion.w * 12.0) * 0.85, isRouting);
    let dx = sy0 * stepOff + cy0 * weaveOff;
    let dz = cy0 * stepOff - sy0 * weaveOff;
    px = s.basePosYaw.x + dx;
    pz = s.basePosYaw.z + dz;
    py = s.basePosYaw.y + dx * s.slope.x + dz * s.slope.y;
    yaw = baseYaw + select(0.0, cos(t * 1.15 + s.motion.w * 12.0) * 0.34, isRouting);
    walkW = max(s.slope.z, select(0.92, 1.48, isRouting));
    let walkT = armyCfg.x * walkW + s.motion.w;
    walkF = fract(walkT * armyCfg.z / walkFrames) * walkFrames;
    drillCode = select(4.0, 0.0, isRouting);
  } else if (mode > 0.25) {
    // Mode 0.5: Active Perimeter Guard Sentry (constant-speed linear beat with endpoint alert pauses).
    let span = max(s.slope.w, 4.0);
    let halfSpan = 0.5 * span;
    let speed = max(s.slope.z, 1.08);
    let legDur = span / speed;
    let pauseT = 2.4;
    let halfCyc = legDur + pauseT;
    let fullCyc = 2.0 * halfCyc;
    let cycNum = floor(t / fullCyc);
    let cycT = t - cycNum * fullCyc;

    var along = -halfSpan;
    var legWalkM = 0.0;
    var speedNorm = 0.0;
    var lookScan = 0.0;
    yaw = baseYaw;

    if (cycT < legDur) {
      let lp = armyLegProg(cycT / legDur);
      along = -halfSpan + lp.x * span;
      legWalkM = lp.x * span;
      speedNorm = lp.y;
      yaw = baseYaw;
    } else if (cycT < halfCyc) {
      let pt = cycT - legDur;
      along = halfSpan;
      legWalkM = span;
      if (pt < pauseT - 0.45) {
        lookScan = sin(pt * 2.3) * 0.28;
        yaw = baseYaw + lookScan;
      } else {
        yaw = armyLerpAngle(baseYaw, baseYaw + PI, smoothstep(pauseT - 0.45, pauseT, pt));
      }
    } else if (cycT < halfCyc + legDur) {
      let lp = armyLegProg((cycT - halfCyc) / legDur);
      along = halfSpan - lp.x * span;
      legWalkM = span + lp.x * span;
      speedNorm = lp.y;
      yaw = baseYaw + PI;
    } else {
      let pt = cycT - (halfCyc + legDur);
      along = -halfSpan;
      legWalkM = 2.0 * span;
      if (pt < pauseT - 0.45) {
        lookScan = sin(pt * 2.3) * 0.28;
        yaw = baseYaw + PI + lookScan;
      } else {
        yaw = armyLerpAngle(baseYaw + PI, baseYaw, smoothstep(pauseT - 0.45, pauseT, pt));
      }
    }

    let dx = sin(baseYaw) * along;
    let dz = cos(baseYaw) * along;
    px = s.basePosYaw.x + dx;
    pz = s.basePosYaw.z + dz;
    py = s.basePosYaw.y + dx * s.slope.x + dz * s.slope.y;
    let totalWalkM = cycNum * (2.0 * span) + legWalkM;
    let standFrame = select(0.0, walkFrames * 0.49, s.motion.w > 0.5);
    let mv = smoothstep(0.06, 0.32, speedNorm);
    walkW = mix(0.48, 1.0, mv);
    walkF = mix(standFrame, fract(totalWalkM / strideM + s.motion.w) * walkFrames, mv);
    drillCode = 4.0;
  } else {
    // Mode 0.0: Stationary watch post fallback (grounded narrow-stance attention guard at Shoulder Arms).
    let lookSway = sin(t * 0.29 + s.motion.w * 6.2831853) * 0.14 + cos(t * 0.17 + s.motion.z * 0.7) * 0.06;
    yaw = baseYaw + lookSway;
    let shift = 0.045 * sin(t * 0.62 + s.motion.z);
    walkW = clamp(0.48 + shift, 0.40, 0.56);
    walkF = clamp(s.slope.w * walkFrames + sin(t * 0.48 + s.motion.z) * 0.55, 0.0, walkFrames - 0.01);
    drillCode = 4.0;
  }

  let cy = cos(yaw);
  let sy = sin(yaw);
  let aBase = i * 9u;
  armyActors[aBase + 0u] = vec4f(cy * scale, 0.0, -sy * scale, 0.0);
  armyActors[aBase + 1u] = vec4f(0.0, scale, 0.0, 0.0);
  armyActors[aBase + 2u] = vec4f(sy * scale, 0.0, cy * scale, 0.0);
  armyActors[aBase + 3u] = vec4f(px, py, pz, 1.0);
  armyActors[aBase + 5u].w = drillCode;
  let idleF = fract(t * armyCfg.y / idleFrames) * idleFrames;
  // Pack actor-local hill slope pitch into clip mode (1.0 +/- 0.225, strictly inside (0.5, 1.5)) for GPU uphill/downhill lean.
  let slopePitch = clamp(atan(s.slope.x * sy + s.slope.y * cy), -0.45, 0.45);
  armyClipStates[i] = vec4f(idleF, walkF, walkW, 1.0 + slopePitch * 0.5);
}
`;

const BOARD_ARMY_SKIN_TONES = Object.freeze([
  [0.76, 0.45, 0.29], [0.68, 0.38, 0.22], [0.58, 0.30, 0.16], [0.42, 0.19, 0.10], [0.72, 0.41, 0.25],
]);
const BOARD_ARMY_HAIR_TONES = Object.freeze([
  [0.011, 0.010, 0.009], // Jet black
  [0.024, 0.017, 0.012], // Deep espresso brown
  [0.042, 0.028, 0.018], // Dark Iberian chestnut
  [0.064, 0.045, 0.028], // Warm walnut brown
  [0.018, 0.014, 0.011], // Raven dark brown
  [0.098, 0.074, 0.044], // Sandy chestnut
  [0.082, 0.036, 0.016], // Dark natural auburn
]);
const BOARD_ARMY_FALLBACK_LIVERY = Object.freeze([
  [0.24, 0.068, 0.056], // Muted madder crimson wool
  [0.075, 0.115, 0.195], // Woad navy doublet
  [0.095, 0.150, 0.082], // Dark Lincoln wool green
  [0.235, 0.175, 0.068], // Aged buff / ochre wool
  [0.155, 0.088, 0.165], // Murrey plum broadcloth
  [0.195, 0.118, 0.072], // Russet leather/umber
]);
const BOARD_ARMY_WOOL_TROUSERS = Object.freeze([
  [0.056, 0.052, 0.048], // Charcoal broadcloth
  [0.076, 0.058, 0.042], // Weathered umber wool
  [0.048, 0.058, 0.072], // Slate iron hose
  [0.068, 0.062, 0.050], // Dark taupe wool
  [0.086, 0.056, 0.040], // Russet homespun
]);

function boardArmyHashU32(a, b = 0) {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

function boardArmyHexToLinearRGB(hex) {
  if (typeof hex !== 'number' || !Number.isFinite(hex)) return null;
  const r = ((hex >>> 16) & 255) / 255;
  const g = ((hex >>> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  const toLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return [
    Math.max(0.025, Math.min(0.65, toLin(r))),
    Math.max(0.025, Math.min(0.65, toLin(g))),
    Math.max(0.025, Math.min(0.65, toLin(b))),
  ];
}

// Mutes raw heraldic house sigil colors into historically grounded 1550s dyed broadcloth & iron/leather wool,
// preventing glowing neon banana-yellow or oversaturated uniform clones across standing garrisons.
function boardArmyMuteCloth(rgb, woolBase, woolBlend, desat, maxCh) {
  const luma = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114;
  return [0, 1, 2].map((k) => {
    const soft = rgb[k] * (1 - desat) + luma * desat;
    const dyed = soft * (1 - woolBlend) + woolBase[k] * woolBlend;
    return Number(Math.max(0.024, Math.min(maxCh, dyed)).toFixed(4));
  });
}

export function boardArmyLiveryForHost(host) {
  const hues = Array.isArray(host?.sigilHue) ? host.sigilHue : null;
  const rawPrimary = boardArmyHexToLinearRGB(hues?.[0]) ?? BOARD_ARMY_FALLBACK_LIVERY[Math.abs(host?.house | 0) % BOARD_ARMY_FALLBACK_LIVERY.length];
  const rawSecondary = boardArmyHexToLinearRGB(hues?.[1]) ?? [rawPrimary[0] * 0.45, rawPrimary[1] * 0.45, rawPrimary[2] * 0.45];
  const shirt = boardArmyMuteCloth(rawPrimary, [0.078, 0.066, 0.056], 0.34, 0.30, 0.30);
  const trousers = boardArmyMuteCloth(rawSecondary, [0.062, 0.056, 0.049], 0.72, 0.42, 0.16);
  return { shirt, trousers };
}

export function boardArmySoldierAttire(livery, seed, isCommander = false) {
  const h = boardArmyHashU32(seed, isCommander ? 73 : 41);
  const shade = isCommander ? 1.06 : (0.80 + ((h & 63) / 63) * 0.34);
  const warm = (((h >>> 6) & 31) / 31 - 0.5) * 0.030;
  const wool = BOARD_ARMY_WOOL_TROUSERS[(h >>> 11) % BOARD_ARMY_WOOL_TROUSERS.length];
  const hoseMix = isCommander ? 0.35 : (0.45 + (((h >>> 14) & 15) / 15) * 0.40);
  const shirt = [
    Math.max(0.024, Math.min(0.32, livery.shirt[0] * shade + warm)),
    Math.max(0.024, Math.min(0.30, livery.shirt[1] * shade)),
    Math.max(0.022, Math.min(0.28, livery.shirt[2] * shade - warm * 0.7)),
  ];
  const trousers = [
    Math.max(0.022, Math.min(0.17, (livery.trousers[0] * (1 - hoseMix) + wool[0] * hoseMix) * (0.86 + (((h >>> 18) & 15) / 15) * 0.28))),
    Math.max(0.022, Math.min(0.16, (livery.trousers[1] * (1 - hoseMix) + wool[1] * hoseMix) * (0.86 + (((h >>> 18) & 15) / 15) * 0.28))),
    Math.max(0.020, Math.min(0.15, (livery.trousers[2] * (1 - hoseMix) + wool[2] * hoseMix) * (0.86 + (((h >>> 18) & 15) / 15) * 0.28))),
  ];
  // Varied 1550s hair (1..4) and beard (0..3, with explicit clean-shaven bit 8 = 256) so guards are individuals.
  const hairCode = 1 + ((h >>> 22) % 4);
  const beardRoll = (h >>> 25) & 7;
  const beardCode = isCommander ? (1 + (beardRoll % 3)) : (beardRoll < 3 ? 0 : beardRoll < 5 ? 1 : beardRoll < 7 ? 2 : 3);
  const compMask = hairCode | (beardCode << 6) | 256;
  return { shirt, trousers, compMask };
}

// Relocates idle garrisoned standing hosts clear of the central civic market plaza onto an outer citadel,
// rampart green, or gatehouse muster yard (>= 38 m from plaza center, favoring elevated defensible ground).
export function selectGarrisonMusterSite({
  cx, cz, px, pz, placeRadius = 55, hostSeed = 1, sampleGround, clearOfObstacles,
}) {
  const minPlazaClear = Math.max(38, (placeRadius || 55) * 0.52);
  if (Math.hypot(cx - px, cz - pz) >= minPlazaClear && clearOfObstacles(cx, cz, 8.5)) {
    return { x: cx, z: cz, relocated: false };
  }
  const baseAng = (boardArmyHashU32(hostSeed, 19) % 360) * (Math.PI / 180);
  const r = Math.max(48, placeRadius || 55);
  const radii = [
    Math.max(44, r * 0.68),
    Math.max(58, r * 0.88),
    Math.max(76, r * 1.10),
    Math.max(98, r * 1.32),
  ];
  let best = null;
  for (const rad of radii) {
    for (let tryK = 0; tryK < 16; tryK++) {
      const ta = baseAng + tryK * (Math.PI / 8);
      const tx = px + Math.cos(ta) * rad;
      const tz = pz + Math.sin(ta) * rad;
      const gy = sampleGround(tx, tz);
      if (!(gy > 1.4)) continue;
      if (!clearOfObstacles(tx, tz, 6.2)) continue;
      // Favor elevated citadel / uphill rampart muster yards at natural town perimeter distance.
      const score = gy * 1.35 - Math.abs(rad - Math.max(54, r * 0.78)) * 0.14;
      if (!best || score > best.score) best = { x: tx, z: tz, score };
    }
    if (best) return { x: best.x, z: best.z, relocated: true };
  }
  // Last-resort outer perimeter ring clear of the market monument.
  for (let tryK = 0; tryK < 16; tryK++) {
    const ta = baseAng + tryK * (Math.PI / 8);
    const tx = px + Math.cos(ta) * Math.max(44, minPlazaClear + 6);
    const tz = pz + Math.sin(ta) * Math.max(44, minPlazaClear + 6);
    if (sampleGround(tx, tz) > 1.0 && clearOfObstacles(tx, tz, 3.0)) {
      return { x: tx, z: tz, relocated: true };
    }
  }
  return { x: cx, z: cz, relocated: false };
}

function boardArmyClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function boardArmySmoothstep(e0, e1, x) {
  const t = boardArmyClamp((x - e0) / Math.max(e1 - e0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}
function boardArmyLerpAngle(a, b, u) {
  const diff = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + diff * boardArmyClamp(u, 0, 1);
}
function boardArmyLegProg(uIn) {
  const u = boardArmyClamp(uIn, 0, 1);
  const e = 0.08;
  const norm = 1.0 / (1.0 - e);
  if (u <= 0) return [0, 0];
  if (u >= 1) return [1, 0];
  if (u < e) return [0.5 * u * u / e * norm, u / e];
  if (u > 1 - e) {
    const r = 1 - u;
    return [1 - 0.5 * r * r / e * norm, r / e];
  }
  return [(u - 0.5 * e) * norm, 1];
}

function boardArmySamplePolyJS(waypoints, wpStart, wpCount, dIn) {
  if (!waypoints || waypoints.length < 8) return { x: 0, y: 0, z: 0, yaw: 0 };
  const maxIdx = Math.floor(waypoints.length / 4) - 1;
  const n = Math.max(2, wpCount | 0);
  const i0Base = Math.min(Math.max(0, wpStart | 0), maxIdx);
  const iLast = Math.min(i0Base + n - 1, maxIdx);
  const totalL = Math.max(waypoints[iLast * 4 + 3], 1e-3);
  const d = boardArmyClamp(dIn, 0, totalL);
  let seg = i0Base;
  for (let k = 0; k < 31; k++) {
    if (i0Base + k + 1 >= iLast) break;
    if (waypoints[(i0Base + k + 1) * 4 + 3] >= d) { seg = i0Base + k; break; }
    seg = i0Base + k + 1;
  }
  const aOff = Math.min(seg, maxIdx) * 4;
  const bOff = Math.min(seg + 1, iLast) * 4;
  const segLen = Math.max(waypoints[bOff + 3] - waypoints[aOff + 3], 1e-4);
  const u = boardArmyClamp((d - waypoints[aOff + 3]) / segLen, 0, 1);
  const x = waypoints[aOff] + (waypoints[bOff] - waypoints[aOff]) * u;
  const y = waypoints[aOff + 1] + (waypoints[bOff + 1] - waypoints[aOff + 1]) * u;
  const z = waypoints[aOff + 2] + (waypoints[bOff + 2] - waypoints[aOff + 2]) * u;
  const tx = waypoints[bOff] - waypoints[aOff];
  const tz = waypoints[bOff + 2] - waypoints[aOff + 2];
  const yaw = tx * tx + tz * tz > 1e-8 ? Math.atan2(tx, tz) : 0;
  return { x, y, z, yaw };
}

function boardArmyPolyHeadingJS(waypoints, wpStart, wpCount, d, dir) {
  const pBack = boardArmySamplePolyJS(waypoints, wpStart, wpCount, d - 0.65 * dir);
  const pAhead = boardArmySamplePolyJS(waypoints, wpStart, wpCount, d + 0.65 * dir);
  const dx = pAhead.x - pBack.x, dz = pAhead.z - pBack.z;
  return dx * dx + dz * dz > 1e-8 ? Math.atan2(dx, dz) : 0;
}

// Exact 1:1 JS mirror of BOARD_ARMY_STEP_WGSL for sparse `locate()` picking, folkCard tooltips, and deterministic tests
// (zero per-frame CPU loop: only evaluated on demand when inspecting or clicking an army soldier).
export function evalBoardArmyMotion(p, simTime = 0, waypoints = null) {
  const baseX = p.baseX ?? p.x ?? 0;
  const baseY = p.baseY ?? p.y ?? 0;
  const baseZ = p.baseZ ?? p.z ?? 0;
  const baseYaw = p.baseYaw ?? p.yaw ?? 0;
  const mode = p.motionMode ?? (p.isMarching ? BOARD_ARMY_MODE.MARCH : BOARD_ARMY_MODE.WATCH);
  const timeOffset = p.time ?? 0;
  const walkOffset = p.walkTime ?? 0;
  const dydx = p.dydx ?? 0;
  const dydz = p.dydz ?? 0;
  const speedOrWalk = p.speedOrWalk ?? p.walk ?? 1.15;
  const runOrStance = p.patrolOrStance ?? 0;
  const wpStart = p.wpStart ?? 0;
  const wpCount = p.wpCount ?? 0;
  const wpTotalLen = p.wpTotalLen ?? 0;
  const fileSlotDist = p.fileSlotDist ?? 0;

  const t = Math.max(0, simTime + timeOffset);
  const PI = Math.PI;
  const HALF_PI = Math.PI * 0.5;
  let px = baseX, py = baseY, pz = baseZ, yaw = baseYaw;
  let walkW = 0.48, drillCode = 4, moving = false;
  let dutyLabel = 'Standing watch at attention';

  if (mode > 1.875) {
    const totalL = Math.max(wpTotalLen, 8.0);
    const slotDist = boardArmyClamp(fileSlotDist, 0, Math.max(0, totalL - 5.0));
    const usableLen = Math.max(totalL - 4.2, 4.0);
    const speed = Math.max(speedOrWalk, 1.12);
    const legDur = usableLen / speed;
    const pauseT = 2.6;
    const halfCyc = legDur + pauseT;
    const fullCyc = 2.0 * halfCyc;
    const cycT = t - Math.floor(t / fullCyc) * fullCyc;

    let curDist = slotDist, speedNorm = 0, dir = 1, lookScan = 0, turnBlend = 0;
    if (cycT < legDur) {
      const [prog, sn] = boardArmyLegProg(cycT / legDur);
      curDist = slotDist + prog * usableLen;
      speedNorm = sn; dir = 1;
    } else if (cycT < halfCyc) {
      const pt = cycT - legDur;
      curDist = slotDist + usableLen;
      dir = 1;
      if (pt < pauseT - 0.50) lookScan = Math.sin(pt * 2.15) * 0.28;
      else turnBlend = boardArmySmoothstep(pauseT - 0.50, pauseT, pt);
    } else if (cycT < halfCyc + legDur) {
      const [prog, sn] = boardArmyLegProg((cycT - halfCyc) / legDur);
      curDist = slotDist + (1 - prog) * usableLen;
      speedNorm = sn; dir = -1;
    } else {
      const pt = cycT - (halfCyc + legDur);
      curDist = slotDist;
      dir = -1;
      if (pt < pauseT - 0.50) lookScan = Math.sin(pt * 2.15) * 0.28;
      else turnBlend = boardArmySmoothstep(pauseT - 0.50, pauseT, pt);
    }
    const sample = boardArmySamplePolyJS(waypoints, wpStart, wpCount, curDist);
    px = sample.x; py = sample.y; pz = sample.z;
    const headNow = boardArmyPolyHeadingJS(waypoints, wpStart, wpCount, curDist, dir);
    const headNext = boardArmyPolyHeadingJS(waypoints, wpStart, wpCount, curDist, -dir);
    yaw = boardArmyLerpAngle(headNow, headNext, turnBlend) + lookScan;
    const mv = boardArmySmoothstep(0.06, 0.32, speedNorm);
    walkW = 0.48 + (1.0 - 0.48) * mv;
    moving = mv > 0.25;
    drillCode = 4;
    dutyLabel = moving ? 'Patrolling the town streets' : 'Standing watch on street patrol';
  } else if (mode > 1.25) {
    const isOfficer = mode > 1.625;
    const drillRun = Math.max(runOrStance, 5.5);
    const cyc = t - Math.floor(t / BOARD_ARMY_DRILL_CYCLE_S) * BOARD_ARMY_DRILL_CYCLE_S;
    const fwdX = Math.sin(baseYaw), fwdZ = Math.cos(baseYaw);
    let fwdOff = 0, speedNorm = 0;

    if (cyc < 7.5) {
      const [prog, sn] = boardArmyLegProg(cyc / 7.5);
      fwdOff = prog * drillRun; speedNorm = sn; yaw = baseYaw;
      drillCode = isOfficer ? 6 : 4;
      dutyLabel = isOfficer ? 'Leading Tercio march drill' : 'Marching in Tercio drill';
    } else if (cyc < 11.5) {
      fwdOff = drillRun;
      const turnU = boardArmySmoothstep(7.5, 8.0, cyc);
      yaw = isOfficer ? baseYaw - HALF_PI * turnU : baseYaw;
      drillCode = isOfficer ? 6 : 5;
      dutyLabel = isOfficer ? 'Inspecting ranks (Present Arms)' : 'Drilling (Present Arms)';
    } else if (cyc < 14.5) {
      fwdOff = drillRun;
      const turnU = boardArmySmoothstep(11.5, 12.0, cyc);
      yaw = isOfficer ? baseYaw - HALF_PI : baseYaw + HALF_PI * turnU;
      drillCode = 4;
      dutyLabel = isOfficer ? 'Commanding garrison drill' : 'Drilling (Right-Face)';
    } else if (cyc < 17.5) {
      fwdOff = drillRun;
      yaw = isOfficer ? baseYaw - HALF_PI : baseYaw + HALF_PI;
      drillCode = (cyc >= 14.8 && cyc <= 17.2) ? 7 : 4;
      dutyLabel = isOfficer ? 'Returning garrison salute' : 'Saluting the commander';
    } else if (cyc < 19.5) {
      fwdOff = drillRun;
      const turnU = boardArmySmoothstep(17.5, 18.2, cyc);
      yaw = isOfficer
        ? boardArmyLerpAngle(baseYaw - HALF_PI, baseYaw + PI, turnU)
        : boardArmyLerpAngle(baseYaw + HALF_PI, baseYaw + PI, turnU);
      drillCode = 4;
      dutyLabel = isOfficer ? 'Commanding counter-march' : 'Drilling (About-Face)';
    } else if (cyc < 27.0) {
      const [prog, sn] = boardArmyLegProg((cyc - 19.5) / 7.5);
      fwdOff = (1 - prog) * drillRun; speedNorm = sn; yaw = baseYaw + PI;
      drillCode = isOfficer ? 6 : 4;
      dutyLabel = isOfficer ? 'Leading Tercio counter-march' : 'Counter-marching in drill';
    } else if (cyc < 31.0) {
      fwdOff = 0;
      const turnU = boardArmySmoothstep(27.0, 27.7, cyc);
      yaw = isOfficer
        ? boardArmyLerpAngle(baseYaw + PI, baseYaw - HALF_PI, turnU)
        : boardArmyLerpAngle(baseYaw + PI, baseYaw, turnU);
      const inPresent = cyc >= 27.8;
      drillCode = inPresent ? (isOfficer ? 6 : 5) : 4;
      dutyLabel = isOfficer ? 'Inspecting ranks (Present Arms)' : 'Drilling (Present Arms)';
    } else {
      fwdOff = 0;
      const turnU = boardArmySmoothstep(31.0, 31.7, cyc);
      yaw = isOfficer ? boardArmyLerpAngle(baseYaw - HALF_PI, baseYaw, turnU) : baseYaw;
      drillCode = 4;
      dutyLabel = isOfficer ? 'Commanding garrison drill' : 'Dressing ranks at attention';
    }
    const dx = fwdX * fwdOff, dz = fwdZ * fwdOff;
    px = baseX + dx; pz = baseZ + dz; py = baseY + dx * dydx + dz * dydz;
    const mv = boardArmySmoothstep(0.06, 0.32, speedNorm);
    walkW = 0.48 + (1.0 - 0.48) * mv;
    moving = mv > 0.25;
  } else if (mode > 0.75) {
    const isRouting = runOrStance < -0.5;
    const stepOff = isRouting ? Math.sin(t * 0.34 + timeOffset) * 2.8 : Math.sin(t * 0.16) * 1.6;
    const weaveOff = isRouting ? Math.sin(t * 1.15 + walkOffset * 12.0) * 0.85 : 0;
    const cy0 = Math.cos(baseYaw), sy0 = Math.sin(baseYaw);
    const dx = sy0 * stepOff + cy0 * weaveOff, dz = cy0 * stepOff - sy0 * weaveOff;
    px = baseX + dx; pz = baseZ + dz; py = baseY + dx * dydx + dz * dydz;
    yaw = isRouting ? baseYaw + Math.cos(t * 1.15 + walkOffset * 12.0) * 0.34 : baseYaw;
    walkW = Math.max(speedOrWalk, isRouting ? 1.48 : 0.92);
    moving = true;
    drillCode = isRouting ? 0 : 4;
    dutyLabel = isRouting ? 'Fleeing in rout' : 'Marching in column';
  } else if (mode > 0.25) {
    const span = Math.max(runOrStance, 4.0);
    const halfSpan = 0.5 * span;
    const speed = Math.max(speedOrWalk, 1.08);
    const legDur = span / speed;
    const pauseT = 2.4;
    const halfCyc = legDur + pauseT;
    const fullCyc = 2.0 * halfCyc;
    const cycT = t - Math.floor(t / fullCyc) * fullCyc;
    let along = -halfSpan, speedNorm = 0;
    if (cycT < legDur) {
      const [prog, sn] = boardArmyLegProg(cycT / legDur);
      along = -halfSpan + prog * span; speedNorm = sn; yaw = baseYaw;
    } else if (cycT < halfCyc) {
      const pt = cycT - legDur;
      along = halfSpan;
      yaw = pt < pauseT - 0.45
        ? baseYaw + Math.sin(pt * 2.3) * 0.28
        : boardArmyLerpAngle(baseYaw, baseYaw + PI, boardArmySmoothstep(pauseT - 0.45, pauseT, pt));
    } else if (cycT < halfCyc + legDur) {
      const [prog, sn] = boardArmyLegProg((cycT - halfCyc) / legDur);
      along = halfSpan - prog * span; speedNorm = sn; yaw = baseYaw + PI;
    } else {
      const pt = cycT - (halfCyc + legDur);
      along = -halfSpan;
      yaw = pt < pauseT - 0.45
        ? baseYaw + PI + Math.sin(pt * 2.3) * 0.28
        : boardArmyLerpAngle(baseYaw + PI, baseYaw, boardArmySmoothstep(pauseT - 0.45, pauseT, pt));
    }
    const dx = Math.sin(baseYaw) * along, dz = Math.cos(baseYaw) * along;
    px = baseX + dx; pz = baseZ + dz; py = baseY + dx * dydx + dz * dydz;
    const mv = boardArmySmoothstep(0.06, 0.32, speedNorm);
    walkW = 0.48 + (1.0 - 0.48) * mv;
    moving = mv > 0.25;
    drillCode = 4;
    dutyLabel = moving ? 'Walking perimeter guard beat' : 'Scanning perimeter watch post';
  } else {
    yaw = baseYaw + Math.sin(t * 0.29 + walkOffset * Math.PI * 2) * 0.14 + Math.cos(t * 0.17 + timeOffset * 0.7) * 0.06;
    walkW = boardArmyClamp(0.48 + 0.045 * Math.sin(t * 0.62 + timeOffset), 0.40, 0.56);
    drillCode = 4;
    dutyLabel = 'Standing watch at attention';
  }

  return { x: px, y: py, z: pz, yaw, walkW, drillCode, dutyLabel, moving };
}

// Extracts dry, obstacle-free, hill-hugging town street patrol polylines from `port.streets` around a settlement
// so garrison watch squads patrol real cobbled avenues and waterfront quays instead of standing idle in formation.
export function extractTownPatrolRoutes({
  streets,
  px,
  pz,
  placeRadius = 60,
  sampleGround,
  clearOfObstacles,
  inlandWaterAt = null,
  bridgeAt = null,
  maxRoutes = 4,
  hostSeed = 1,
}) {
  if (!streets || typeof sampleGround !== 'function') return [];
  const searchR = Math.max(150, (placeRadius || 60) * 2.4);
  const rawWays = typeof streets?.wayGrid?.waysInBox === 'function'
    ? streets.wayGrid.waysInBox(px - searchR, pz - searchR, px + searchR, pz + searchR)
    : (streets?.allWays ?? streets?.ways ?? (Array.isArray(streets) ? streets : []));
  if (!Array.isArray(rawWays) || !rawWays.length) return [];

  const isPointClean = (x, z) => {
    if (Math.hypot(x - px, z - pz) > searchR) return null;
    const y = sampleGround(x, z);
    if (!Number.isFinite(y) || y <= 0.55) return null;
    const br = typeof bridgeAt === 'function' ? bridgeAt(x, z) : null;
    if (!br && typeof inlandWaterAt === 'function') {
      const w = inlandWaterAt(x, z);
      if (w && ((Number.isFinite(w.depth) && w.depth > 0.08) || (Number.isFinite(w.surfaceY) && w.surfaceY > y - 0.15))) {
        return null;
      }
    }
    if (typeof clearOfObstacles === 'function' && !clearOfObstacles(x, z, 0.90)) return null;
    return Number.isFinite(br?.y) ? Math.max(y, br.y) : y;
  };

  const candidates = [];
  const finalizeRun = (run, widthHint) => {
    if (run.length < 3) return;
    let totalLen = run[run.length - 1].cumDist;
    if (totalLen < 18.0) return;
    // Trim 1.8 m off ends on long streets so squad turnarounds stay comfortably inside the street corridor.
    let lo = 0, hi = run.length - 1;
    if (totalLen > 26.0) {
      while (lo < hi - 2 && run[lo].cumDist < 1.8) lo++;
      while (hi > lo + 2 && totalLen - run[hi].cumDist < 1.8) hi--;
    }
    // Cap patrol beat to ~56 m so players encounter passing watch squads frequently.
    const startD = run[lo].cumDist;
    const maxBeatM = 56.0;
    while (hi > lo + 2 && (run[hi].cumDist - startD) > maxBeatM) hi--;
    const sliced = run.slice(lo, hi + 1);
    if (sliced.length < 3) return;
    // Resample/thin to <= 22 waypoints (~3.5-4.5 m spacing) while preserving endpoints & cumDist from 0.
    const wps = [];
    let acc = 0;
    let prev = sliced[0];
    wps.push({ x: prev.x, y: prev.y, z: prev.z, cumDist: 0 });
    for (let i = 1; i < sliced.length; i++) {
      const cur = sliced[i];
      const seg = Math.hypot(cur.x - prev.x, cur.z - prev.z);
      const isLast = i === sliced.length - 1;
      if (!isLast && seg < 2.8 && wps.length > 0) continue;
      if (seg < 0.15) continue;
      acc += seg;
      wps.push({ x: cur.x, y: cur.y, z: cur.z, cumDist: acc });
      prev = cur;
      if (wps.length >= 22) break;
    }
    const len = wps[wps.length - 1].cumDist;
    if (wps.length < 3 || len < 16.0) return;
    const mid = wps[Math.floor(wps.length * 0.5)];
    const distTown = Math.hypot(mid.x - px, mid.z - pz);
    // Favor visible town streets & waterfront routes 18..115 m from town center, with good street width.
    const townBand = 1.0 - Math.min(1.0, Math.abs(distTown - 52) / 95);
    const lenScore = Math.min(1.0, len / 42);
    const widthScore = Math.min(1.0, (widthHint || 3.2) / 4.5);
    const tie = ((boardArmyHashU32(hostSeed, Math.round(mid.x * 3) ^ Math.round(mid.z * 7)) & 255) / 255) * 0.05;
    candidates.push({
      waypoints: wps,
      length: len,
      midX: mid.x,
      midZ: mid.z,
      score: townBand * 2.2 + lenScore * 1.1 + widthScore * 0.6 + tie,
    });
  };

  for (let wi = 0; wi < rawWays.length; wi++) {
    const way = rawWays[wi];
    if (!way || way.poly || !Array.isArray(way.points) || way.points.length < 2) continue;
    const pts = way.points;
    const widthHint = Number.isFinite(pts[0]?.[2]) ? pts[0][2] : 3.2;
    let run = [];
    let runDist = 0;
    let prevClean = null;
    for (let pi = 0; pi < pts.length - 1; pi++) {
      const a = pts[pi], b = pts[pi + 1];
      const ax = a[0], az = a[1], bx = b[0], bz = b[1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (!(segLen > 0.2)) continue;
      const steps = Math.max(1, Math.ceil(segLen / 3.4));
      for (let s = (pi === 0 ? 0 : 1); s <= steps; s++) {
        const u = s / steps;
        const x = ax + (bx - ax) * u;
        const z = az + (bz - az) * u;
        const y = isPointClean(x, z);
        if (y === null) {
          if (run.length >= 3) finalizeRun(run, widthHint);
          run = [];
          runDist = 0;
          prevClean = null;
          continue;
        }
        if (prevClean) {
          const stepD = Math.hypot(x - prevClean.x, z - prevClean.z);
          const grade = Math.abs(y - prevClean.y) / Math.max(stepD, 0.5);
          if (grade > 0.48) {
            if (run.length >= 3) finalizeRun(run, widthHint);
            run = [{ x, y, z, cumDist: 0 }];
            runDist = 0;
            prevClean = { x, y, z };
            continue;
          }
          runDist += stepD;
        }
        const pt = { x, y, z, cumDist: runDist };
        run.push(pt);
        prevClean = pt;
      }
    }
    if (run.length >= 3) finalizeRun(run, widthHint);
  }

  candidates.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of candidates) {
    if (picked.length >= maxRoutes) break;
    if (picked.every((p) => Math.hypot(c.midX - p.midX, c.midZ - p.midZ) >= 24.0)) picked.push(c);
  }
  if (picked.length < maxRoutes) {
    for (const c of candidates) {
      if (picked.length >= maxRoutes) break;
      if (picked.includes(c)) continue;
      if (picked.every((p) => Math.hypot(c.midX - p.midX, c.midZ - p.midZ) >= 12.0)) picked.push(c);
    }
  }
  return picked;
}

// Finds a clear, dry, planar parade-ground drill lane at `(cx, cz)` for a synchronized Tercio drill squad + flank Commander.
export function selectGarrisonDrillLane({
  cx, cz, baseYaw = 0, cols = 3, rows = 2, colSpacing = 1.65, rowSpacing = 1.85, sampleGround, clearOfObstacles,
}) {
  const halfW = (cols - 1) * 0.5 * colSpacing;
  const depthBack = (rows - 1) * rowSpacing;
  let best = null;
  for (let dirK = 0; dirK < 8; dirK++) {
    const yaw = baseYaw + dirK * (Math.PI / 4);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    for (const run of [9.6, 7.8, 6.2]) {
      let ok = true;
      let maxCurv = 0;
      let maxGrade = 0;
      // Check formation corners + center + right-flank Commander lane across 5 stations along [0, run].
      const testOffsets = [
        [-halfW, 0], [halfW, 0], [0, -depthBack * 0.5],
        [-halfW, -depthBack], [halfW, -depthBack],
        [halfW + 1.9, 0.3], // Drill Commander right flank
      ];
      for (const [lat, back] of testOffsets) {
        const bx = cx + rx * lat + fx * back;
        const bz = cz + rz * lat + fz * back;
        const y0 = sampleGround(bx, bz);
        const yMid = sampleGround(bx + fx * (run * 0.5), bz + fz * (run * 0.5));
        const y1 = sampleGround(bx + fx * run, bz + fz * run);
        if (!(y0 > 0.45 && yMid > 0.45 && y1 > 0.45)) { ok = false; break; }
        const grade = Math.abs(y1 - y0) / run;
        const curv = Math.abs(yMid - 0.5 * (y0 + y1));
        if (grade > 0.26 || curv > 0.38) { ok = false; break; }
        if (grade > maxGrade) maxGrade = grade;
        if (curv > maxCurv) maxCurv = curv;
        for (let st = 0; st <= 4; st++) {
          const d = (st / 4) * run;
          if (!clearOfObstacles(bx + fx * d, bz + fz * d, 1.15)) { ok = false; break; }
        }
        if (!ok) break;
      }
      if (ok) {
        const score = run - maxGrade * 10 - maxCurv * 6;
        if (!best || score > best.score) best = { yaw, run, score };
        break; // longest valid run in this direction
      }
    }
  }
  return best ? { yaw: best.yaw, run: best.run } : null;
}

function findClearSentryBeat({ sx, sz, baseYaw, sampleGround, clearOfObstacles }) {
  let best = null;
  for (let dirK = 0; dirK < 8; dirK++) {
    const yaw = baseYaw + dirK * (Math.PI / 4);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    for (const span of [9.0, 7.2, 5.6, 4.2]) {
      const half = span * 0.5;
      let ok = true;
      const yA = sampleGround(sx - fx * half, sz - fz * half);
      const y0 = sampleGround(sx, sz);
      const yB = sampleGround(sx + fx * half, sz + fz * half);
      if (!(yA > 0.45 && y0 > 0.45 && yB > 0.45)) continue;
      if (Math.abs(yB - yA) / span > 0.32 || Math.abs(y0 - 0.5 * (yA + yB)) > 0.35) continue;
      for (let st = 0; st <= 4; st++) {
        const d = -half + (st / 4) * span;
        if (!clearOfObstacles(sx + fx * d, sz + fz * d, 1.05)) { ok = false; break; }
      }
      if (ok) {
        if (!best || span > best.span) best = { yaw, span };
        break;
      }
    }
  }
  return best;
}

function boardArmyWriteTransform(out, offset, x, y, z, yaw, scale = 1) {
  const c = Math.cos(yaw) * scale, s = Math.sin(yaw) * scale;
  out[offset] = c; out[offset + 1] = 0; out[offset + 2] = -s; out[offset + 3] = 0;
  out[offset + 4] = 0; out[offset + 5] = scale; out[offset + 6] = 0; out[offset + 7] = 0;
  out[offset + 8] = s; out[offset + 9] = 0; out[offset + 10] = c; out[offset + 11] = 0;
  out[offset + 12] = x; out[offset + 13] = y; out[offset + 14] = z; out[offset + 15] = 1;
}

function boardArmyPlaceholderCaptainTex(device) {
  const tex = device.createTexture({
    label: 'board armies placeholder captain tex',
    size: [1, 1],
    format: 'rgba8unorm-srgb',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: tex }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1]);
  return tex;
}

export async function createBoardArmies({
  device,
  frameUBO,
  transView,
  skyView,
  sampClamp,
  envCubeView,
  sunVisBuf,
  shadows,
  shader,
  format = 'rgba16float',
  samples = 4,
  shared = null,
  waterOptics = null,
}) {
  const B = GPUBufferUsage;
  const mkBuf = (label, data, usage) => {
    const b = device.createBuffer({ label, size: Math.max(16, data.byteLength), usage: usage | B.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };

  const [bodies, pipelines] = await Promise.all([
    loadCrewContinuumBodies(device, ['soldier', 'captain']),
    requestCrewContinuumPipelines({ device, shader, format, samples, waterOptics }),
  ]);
  const [soldierBody, captainBody] = bodies;
  const captainTexture = shared?.captainTexture ?? boardArmyPlaceholderCaptainTex(device);
  const captainTexView = shared?.captainTexView ?? captainTexture.createView();
  const captainSampler = shared?.captainSampler ?? device.createSampler({
    label: 'board armies captain sampler',
    magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
    addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8,
  });

  const hullData = new Float32Array(52);
  hullData.set([1, 0, 0, 1], 0);
  hullData.set([0, 1, 0, 0], 4);
  hullData.set([0, 0, -1, 0], 8);
  hullData.set([3.6, 12, 1, 1], 12);
  const hullUBO = mkBuf('board armies world hull', hullData, B.UNIFORM);
  const dryMoisture = mkBuf('board armies dry moisture', new Float32Array(16), B.STORAGE);
  const waypointsData = new Float32Array(MAX_ARMY_WAYPOINTS * 4);
  waypointsData[7] = 1.0; // Non-zero fallback segment length for binding validation before streets load.
  const waypointsBuf = mkBuf('board armies patrol waypoints', waypointsData, B.STORAGE);
  const [clipPipeline, stepPipeline] = await Promise.all([
    shared?.clipPipeline ?? createCrewClipPipeline(device, shader),
    shader(BOARD_ARMY_STEP_WGSL, 'board armies gpu step').then((module) => device.createComputePipelineAsync({
      label: 'board armies gpu step', layout: 'auto', compute: { module, entryPoint: 'main' },
    })),
  ]);

  const makeBatch = (label, body, capacity) => {
    const poses = new Float32Array(capacity * CREW_JOINT_COUNT * 16);
    const actors = new Float32Array(capacity * CREW_ACTOR_FLOATS);
    const seeds = new Float32Array(capacity * BOARD_ARMY_SEED_FLOATS);
    const orderWords = new Uint32Array(Math.max(4, capacity));
    const bones = mkBuf(`${label} joints`, poses, B.STORAGE);
    const actor = mkBuf(`${label} actors`, actors, B.STORAGE);
    const seedBuf = mkBuf(`${label} seeds`, seeds, B.STORAGE);
    const countedBuf = mkBuf(`${label} counted`, new Uint32Array([0, 1, 1, 0]), B.STORAGE | B.INDIRECT);
    const stepCfgBuf = mkBuf(`${label} step cfg`, new Float32Array(4), B.UNIFORM);
    const clip = createCrewClipBatch(device, clipPipeline, body.standIn, bones, capacity, true, true);
    const idleClip = clip.clips[0], walkClip = clip.clips[1];
    const idleRate = idleClip.frames / Math.max(idleClip.duration, 1e-3);
    const walkRate = walkClip.frames / Math.max(walkClip.duration, 1e-3);
    const clipDurBuf = mkBuf(`${label} clip dur`, new Float32Array([idleClip.frames, walkClip.frames, 0, 0]), B.UNIFORM);
    const main = [
      { buffer: frameUBO }, { buffer: hullUBO }, { buffer: bones }, { buffer: actor },
      transView, sampClamp, envCubeView, { buffer: sunVisBuf }, { buffer: dryMoisture }, skyView,
      { binding: 13, resource: captainTexView }, { binding: 14, resource: captainSampler },
    ];
    const cut = createCrewContinuumBatch({
      device, pipelines, body, capacity, samples, frame: frameUBO, hull: hullUBO, bones, actor, main, shadows,
      counted: { buffer: countedBuf, offset: 0 }, ground: true,
    });
    const stepGroup = device.createBindGroup({
      label: `${label} step`,
      layout: stepPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: stepCfgBuf } },
        { binding: 1, resource: { buffer: clipDurBuf } },
        { binding: 2, resource: { buffer: seedBuf } },
        { binding: 3, resource: { buffer: actor } },
        { binding: 4, resource: { buffer: clip.stateBuffer } },
        { binding: 5, resource: { buffer: waypointsBuf } },
      ],
    });
    return {
      body, capacity, actors, seeds, orderWords, bones, actor, seedBuf, countedBuf, stepCfgBuf, clipDurBuf,
      stepGroup, stepCfg: new Float32Array(4), idleRate, walkRate, clip, cut, people: [], activeCount: 0, dirty: false,
    };
  };

  const soldierBatch = makeBatch('board armies soldiers', soldierBody, MAX_ARMY_SOLDIERS);
  const captainBatch = makeBatch('board armies commanders', captainBody, MAX_ARMY_COMMANDERS);
  // The hosts of the land's own peoples, a batch to each body (`${archetype}-male`), fetched when one is first raised;
  // its men wait in `waiting` until it comes. A body that cannot be fetched leaves its hosts undrawn, and says so.
  const nativeBatches = new Map();
  const nativeBatchFor = (archetype) => {
    let entry = nativeBatches.get(archetype);
    if (!entry) {
      entry = { batch: null, waiting: [], error: null };
      nativeBatches.set(archetype, entry);
      loadCrewContinuumBodies(device, [`${archetype}-male`]).then(([body]) => {
        if (destroyed) return;
        entry.batch = makeBatch(`board armies ${archetype} host`, body, MAX_ARMY_SOLDIERS + MAX_ARMY_COMMANDERS);
        entry.batch.people = entry.waiting;
        entry.batch.dirty = true;
      }).catch((error) => { entry.error = error; console.error(`Board armies: the ${archetype} hosts cannot be drawn.`, error); });
    }
    return entry;
  };
  const batches = () => {
    const out = [soldierBatch, captainBatch];
    for (const { batch } of nativeBatches.values()) if (batch) out.push(batch);
    return out;
  };

  let hostRecords = [];
  let summary = { day: 0, war: false, armiesCount: 0, totalStrength: 0, hosts: [] };
  let simOrigin = { x: 0, z: 0 };
  let worldOffsetX = 0, worldOffsetZ = 0;
  let simTime = 0;
  let groundSampler = null;
  let drawEnabled = false;
  let destroyed = false;

  function sampleGround(wx, wz) {
    if (typeof groundSampler === 'function') {
      const y = groundSampler(wx, wz);
      if (Number.isFinite(y)) return y;
    }
    return 0;
  }

  function buildFormations(snapshot, {
    origin = null,
    groundAt = null,
    places = null,
    furniture = null,
    solids = null,
    streets = null,
    inlandWaterAt = null,
    bridgeAt = null,
    indigenousCulture = null,
  } = {}) {
    if (origin) simOrigin = { x: origin.x ?? 0, z: origin.z ?? 0 };
    if (typeof groundAt === 'function') groundSampler = groundAt;
    const obstacles = Array.isArray(furniture) ? furniture : [];
    const hitSolid = (x, z, pad = 1.2) => {
      if (!solids) return false;
      if (typeof solids === 'function' && solids(x, z, pad)) return true;
      if (typeof solids.near !== 'function') return false;
      const near = solids.near(x, z, pad + 6);
      for (let i = 0; i < near.length; i++) {
        const b = near[i];
        const dx = x - b.x, dz = z - b.z;
        const c = b.c ?? 1, s = b.s ?? 0;
        const lx = Math.abs(dx * c - dz * s);
        const lz = Math.abs(dx * s + dz * c);
        if (lx < b.hx + pad && lz < b.hz + pad) return true;
      }
      return false;
    };
    const clearOfObstacles = (x, z, pad = 2.0) => {
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.z)) continue;
        const r = Math.max(o.radius ?? 0, (o.w ?? 2.4) * 0.5, (o.d ?? 2.4) * 0.5) + pad;
        if (Math.hypot(x - o.x, z - o.z) < r) return false;
      }
      return !hitSolid(x, z, pad);
    };
    const pushClearOfObstacles = (x, z, pad = 2.2) => {
      let rx = x, rz = z;
      for (let pass = 0; pass < 4; pass++) {
        let hit = false;
        for (let i = 0; i < obstacles.length; i++) {
          const o = obstacles[i];
          if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.z)) continue;
          const r = Math.max(o.radius ?? 0, (o.w ?? 2.4) * 0.5, (o.d ?? 2.4) * 0.5) + pad;
          const dx = rx - o.x, dz = rz - o.z;
          const d = Math.hypot(dx, dz);
          if (d < r) {
            const nx = d > 1e-3 ? dx / d : 1, nz = d > 1e-3 ? dz / d : 0;
            rx = o.x + nx * (r + 0.5);
            rz = o.z + nz * (r + 0.5);
            hit = true;
          }
        }
        if (solids && typeof solids.hitAt === 'function') {
          const sh = solids.hitAt(rx, rz, pad);
          if (sh) {
            rx += sh.nx * (sh.pen + 0.45);
            rz += sh.nz * (sh.pen + 0.45);
            hit = true;
          }
        } else if (solids && typeof solids.near === 'function') {
          const near = solids.near(rx, rz, pad + 6);
          for (let i = 0; i < near.length; i++) {
            const b = near[i];
            const dx = rx - b.x, dz = rz - b.z;
            const c = b.c ?? 1, s = b.s ?? 0;
            const lx = dx * c - dz * s, lz = dx * s + dz * c;
            const penX = (b.hx + pad) - Math.abs(lx), penZ = (b.hz + pad) - Math.abs(lz);
            if (penX > 0 && penZ > 0) {
              let nlx = lx, nlz = lz;
              if (penX < penZ) nlx = (lx >= 0 ? 1 : -1) * (b.hx + pad + 0.4);
              else nlz = (lz >= 0 ? 1 : -1) * (b.hz + pad + 0.4);
              rx = b.x + nlx * c + nlz * s;
              rz = b.z - nlx * s + nlz * c;
              hit = true;
            }
          }
        }
        if (!hit) break;
      }
      return [rx, rz];
    };
    const rawArmies = Array.isArray(snapshot?.armies) ? snapshot.armies : [];
    const ox = simOrigin.x, oz = simOrigin.z;

    waypointsData.fill(0);
    let waypointCursor = 0;
    const appendWaypoints = (wps) => {
      if (!Array.isArray(wps) || wps.length < 2) return null;
      if (waypointCursor + wps.length > MAX_ARMY_WAYPOINTS) return null;
      const start = waypointCursor;
      for (let k = 0; k < wps.length; k++) {
        const w = wps[k];
        const o = (start + k) * 4;
        waypointsData[o + 0] = w.x;
        waypointsData[o + 1] = w.y;
        waypointsData[o + 2] = w.z;
        waypointsData[o + 3] = w.cumDist;
      }
      waypointCursor += wps.length;
      return { start, count: wps.length, totalLen: wps[wps.length - 1].cumDist };
    };

    const soldiers = [];
    const commanders = [];
    // The men of the land's own peoples' hosts, by the body they are drawn in.
    const natives = new Map();
    let drawnSoldiers = 0, drawnCommanders = 0;
    let totalPatrolMen = 0, totalDrillMen = 0, totalSentryMen = 0;
    const hosts = [];
    let totalStrength = 0;
    // The people a host is raised from: its home's, an earthen town's being the land's own (the region's people's
    // dress, `indigenousCulture`).
    const peopleOf = (a) => {
      const home = Array.isArray(places) && a.at != null ? places[a.at] : null;
      if (!home?.earthen) return null;
      return { cultureId: indigenousCulture, archetype: indigenousArchetypeForCulture(indigenousCulture) };
    };
    // How a man of a host looks: in subdued individual military broadcloth/livery, or in his people's own dress, skin and hair.
    const lookOf = (people, livery, seed, elite, colonial) => {
      if (!people) {
        const attire = boardArmySoldierAttire(livery, seed, elite);
        return { ...colonial, shirt: attire.shirt, trousers: attire.trousers, mask: 0, compMask: attire.compMask, indigenous: false };
      }
      const d = indigenousDress(people.cultureId, 'male', seed % 997, { elite });
      return { shirt: d.shirt, trousers: d.trousers, skin: d.skin, hair: d.hair, face: d.face, mask: d.mask, compMask: 0, indigenous: true };
    };
    const enlist = (people, person, commander) => {
      if (!people) { (commander ? commanders : soldiers).push(person); return; }
      if (!natives.has(people.archetype)) natives.set(people.archetype, []);
      natives.get(people.archetype).push(person);
    };

    // Sort strongest / active field hosts first so they get full rank allocation.
    const sorted = rawArmies
      .filter((a) => {
        if (!a || a.sea) return false;
        const ax = a.pos?.x ?? a.x, az = a.pos?.z ?? a.z;
        return Number.isFinite(ax) && Number.isFinite(az) && (a.strength > 0 || a.men?.length > 0);
      })
      .sort((a, b) => {
        const aField = a.state === 'march' || a.state === 'battle' || a.state === 'siege' ? 1 : 0;
        const bField = b.state === 'march' || b.state === 'battle' || b.state === 'siege' ? 1 : 0;
        return (bField - aField) || ((b.strength || 0) - (a.strength || 0)) || ((a.id || 0) - (b.id || 0));
      });

    for (let hi = 0; hi < sorted.length; hi++) {
      const a = sorted[hi];
      const ax = a.pos?.x ?? a.x, az = a.pos?.z ?? a.z;
      const strength = Math.max(1, Math.round(a.strength || a.men?.length || 0));
      totalStrength += strength;
      const livery = boardArmyLiveryForHost(a), people = peopleOf(a);
      const isMarching = a.state === 'march' || a.state === 'rout';
      const isCombat = a.state === 'battle' || a.state === 'siege';
      const isIdleGarrison = !isMarching && !isCombat;

      let cx = ox + ax;
      let cz = oz + az;
      let placeX = cx, placeZ = cz, placeRadius = 55;
      // When a standing host is garrisoned at its home settlement (idle), muster on an outer citadel, rampart green,
      // or gatehouse muster yard well clear of the central civic market plaza so townsfolk and the player have the square.
      if (isIdleGarrison && Array.isArray(places) && a.at != null && places[a.at]) {
        const pl = places[a.at];
        // `terrain.port.country.places` already stores terrain-local coords (ox + boardX, oz + boardZ);
        // compare distance against `cx, cz` so we NEVER double-add `ox, oz`!
        const rawPx = pl.x ?? cx, rawPz = pl.z ?? cz;
        const offPx = ox + (pl.x ?? 0), offPz = oz + (pl.z ?? 0);
        const useDirect = Math.hypot(rawPx - cx, rawPz - cz) <= Math.hypot(offPx - cx, offPz - cz);
        placeX = useDirect ? rawPx : offPx;
        placeZ = useDirect ? rawPz : offPz;
        placeRadius = pl.radius || 55;
        const site = selectGarrisonMusterSite({
          cx, cz, px: placeX, pz: placeZ, placeRadius, hostSeed: a.id || hi, sampleGround, clearOfObstacles,
        });
        cx = site.x;
        cz = site.z;
      }

      const rawTx = a.target?.tx ?? a.tx, rawTz = a.target?.tz ?? a.tz;
      const tx = Number.isFinite(rawTx) ? (ox + rawTx) : cx;
      const tz = Number.isFinite(rawTz) ? (oz + rawTz) : (cz + 10);
      const hdx = tx - cx, hdz = tz - cz;
      const yaw = Math.hypot(hdx, hdz) > 0.5
        ? Math.atan2(hdx, hdz)
        : ((boardArmyHashU32(a.id || hi, 7) % 360) * (Math.PI / 180));
      const fwdX = Math.sin(yaw), fwdZ = Math.cos(yaw);
      const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);

      // Idle town garrisons show a natural realistic watch contingent (<= 14 guards); active field/combat hosts muster full ranks.
      const roomLeft = MAX_ARMY_SOLDIERS - drawnSoldiers;
      const hostCap = (isMarching || isCombat) ? MAX_SOLDIERS_PER_HOST : MAX_GARRISON_SOLDIERS_PER_HOST;
      const desiredCount = Math.min(hostCap, Math.max(4, Math.round(strength / (isMarching || isCombat ? 4 : 6))));
      const rankCount = Math.min(roomLeft, desiredCount);
      const namedMen = Array.isArray(a.men) ? a.men : [];
      const hostDrillTimeOffset = (boardArmyHashU32(a.id || hi, 113) % 360) * 0.1;

      // Partition idle garrisons into live military duties:
      //   1. Town Street Patrol Detachments (~40%, 2-3 man armed squads patrolling sanitized town streets/quays)
      //   2. Parade-Ground Tercio Drill Squad + Commander (~45%, synchronized 36s march/Present Arms/Salute/counter-march)
      //   3. Active Perimeter Watch Sentries (~15%, constant-speed linear guard beats around the muster perimeter)
      const patrolUploads = [];
      let patrolSquadSize = 0;
      let patrolSoldierCount = 0;
      let drillLane = null;
      let drillSoldierCount = 0;
      let drillCols = 3;
      const drillColSpacing = 1.65, drillRowSpacing = 1.85;

      if (isIdleGarrison && rankCount >= 4) {
        const extracted = streets
          ? extractTownPatrolRoutes({
            streets,
            px: placeX,
            pz: placeZ,
            placeRadius,
            sampleGround,
            clearOfObstacles,
            inlandWaterAt,
            bridgeAt,
            maxRoutes: Math.min(3, Math.max(1, Math.floor(rankCount / 5))),
            hostSeed: a.id || hi,
          })
          : [];
        for (const rt of extracted) {
          const slot = appendWaypoints(rt.waypoints);
          if (slot) patrolUploads.push({ ...slot, waypoints: rt.waypoints });
        }
        if (patrolUploads.length > 0) {
          const maxPatrol = Math.max(2, Math.floor(rankCount * 0.45));
          patrolSquadSize = maxPatrol >= patrolUploads.length * 3 ? 3 : 2;
          patrolSoldierCount = Math.min(maxPatrol, patrolUploads.length * patrolSquadSize);
        }
        const remAfterPatrol = rankCount - patrolSoldierCount;
        const targetDrill = remAfterPatrol >= 4 ? Math.min(8, Math.max(4, Math.round(remAfterPatrol * 0.72))) : 0;
        if (targetDrill >= 4) {
          drillCols = targetDrill >= 6 ? 3 : 2;
          const drillRows = Math.ceil(targetDrill / drillCols);
          drillLane = selectGarrisonDrillLane({
            cx, cz, baseYaw: yaw, cols: drillCols, rows: drillRows,
            colSpacing: drillColSpacing, rowSpacing: drillRowSpacing,
            sampleGround, clearOfObstacles,
          });
          if (drillLane) drillSoldierCount = targetDrill;
        }
      }

      // Commander: leads the Tercio Drill Squad from the right flank when idle with a drill lane, walks a perimeter
      // inspection beat otherwise, or marches at the head of an active field column.
      const drillYaw = drillLane ? drillLane.yaw : yaw;
      const dFwdX = Math.sin(drillYaw), dFwdZ = Math.cos(drillYaw);
      const dRightX = Math.cos(drillYaw), dRightZ = -Math.sin(drillYaw);
      const cmdRawX = drillLane
        ? cx + dRightX * ((drillCols - 1) * 0.5 * drillColSpacing + 1.9) + dFwdX * 0.3
        : cx + fwdX * 2.6;
      const cmdRawZ = drillLane
        ? cz + dRightZ * ((drillCols - 1) * 0.5 * drillColSpacing + 1.9) + dFwdZ * 0.3
        : cz + fwdZ * 2.6;
      const [cmdX, cmdZ] = drillLane ? [cmdRawX, cmdRawZ] : pushClearOfObstacles(cmdRawX, cmdRawZ, 1.4);
      const cmdY = sampleGround(cmdX, cmdZ);
      if (drawnCommanders < MAX_ARMY_COMMANDERS && cmdY > 0.35) {
        drawnCommanders++;
        const cSeed = boardArmyHashU32(a.commander?.id ?? (a.id * 97 + 1), 31);
        const cmdSoul = a.commander ? {
          id: a.commander.id,
          name: a.commander.name,
          age: a.commander.age ?? 36,
          sex: 'm',
          role: a.commander.role || 'commander',
          host: a.name,
          houseName: a.houseName || '',
          state: a.state,
        } : null;
        const cmdLook = lookOf(people, livery, cSeed, true, {
          skin: BOARD_ARMY_SKIN_TONES[cSeed % BOARD_ARMY_SKIN_TONES.length],
          hair: BOARD_ARMY_HAIR_TONES[(cSeed >>> 4) % BOARD_ARMY_HAIR_TONES.length],
          face: [1.0, 1.0, 0.002, 1.0],
        });
        let cmdMode = isMarching ? BOARD_ARMY_MODE.MARCH : BOARD_ARMY_MODE.WATCH;
        let cmdYaw = yaw;
        let cmdSpan = (cSeed & 1) ? 0.49 : 0.0;
        let cmdSpeed = isMarching ? 1.38 : 0.48;
        let cmdTime = (cSeed % 1000) * 0.017;
        let cmdWalkTime = (cSeed % 1000) * 0.001;
        let cmdDyDx = 0, cmdDyDz = 0;
        if (drillLane) {
          cmdMode = BOARD_ARMY_MODE.DRILL_OFFICER;
          cmdYaw = drillLane.yaw;
          cmdSpan = drillLane.run;
          cmdSpeed = 1.24;
          cmdTime = hostDrillTimeOffset;
          cmdWalkTime = 0.0;
          const dyFwd = (sampleGround(cmdX + dFwdX * drillLane.run, cmdZ + dFwdZ * drillLane.run) - cmdY) / drillLane.run;
          cmdDyDx = dyFwd * dFwdX;
          cmdDyDz = dyFwd * dFwdZ;
        } else if (isIdleGarrison) {
          const beat = findClearSentryBeat({ sx: cmdX, sz: cmdZ, baseYaw: yaw, sampleGround, clearOfObstacles });
          if (beat) {
            cmdMode = BOARD_ARMY_MODE.SENTRY;
            cmdYaw = beat.yaw;
            cmdSpan = beat.span;
            cmdSpeed = 1.12;
            const bfx = Math.sin(beat.yaw), bfz = Math.cos(beat.yaw), h = beat.span * 0.5;
            const dyFwd = (sampleGround(cmdX + bfx * h, cmdZ + bfz * h) - sampleGround(cmdX - bfx * h, cmdZ - bfz * h)) / beat.span;
            cmdDyDx = dyFwd * bfx;
            cmdDyDz = dyFwd * bfz;
          }
        } else if (isMarching) {
          cmdDyDx = (sampleGround(cmdX + 1.0, cmdZ) - sampleGround(cmdX - 1.0, cmdZ)) * 0.5;
          cmdDyDz = (sampleGround(cmdX, cmdZ + 1.0) - sampleGround(cmdX, cmdZ - 1.0)) * 0.5;
        }
        enlist(people, {
          hostId: a.id,
          hostName: a.name,
          houseName: a.houseName || '',
          state: a.state,
          x: cmdX, y: cmdY, z: cmdZ, yaw: cmdYaw,
          baseX: cmdX, baseY: cmdY, baseZ: cmdZ, baseYaw: cmdYaw,
          dydx: cmdDyDx, dydz: cmdDyDz,
          isMarching,
          motionMode: cmdMode,
          patrolOrStance: cmdSpan,
          walk: isMarching ? 1.0 : 0.48,
          speedOrWalk: cmdSpeed,
          walkSpeed: cmdSpeed,
          time: cmdTime,
          walkTime: cmdWalkTime,
          wpStart: 0, wpCount: 0, wpTotalLen: 0, fileSlotDist: 0,
          identity: (a.commander?.id ?? (a.id * 97 + 1)) & 0x3fff,
          age: Math.max(20, Math.min(65, Math.round(a.commander?.age ?? 38))),
          ...cmdLook,
          scale: 1.03,
          soul: cmdSoul,
          position: [cmdX, cmdY, cmdZ],
          visible: true,
          name: cmdSoul?.name || `Commander of ${a.name}`,
          sex: 'm',
        }, true);
      }

      // Helper to build a soldier's common identity & soul record.
      const makeSoldierBase = (si) => {
        const sSeed = boardArmyHashU32(a.id * 1009 + si, 53);
        const mRec = namedMen[si] || null;
        const personId = mRec?.id ?? ((a.id || 1) * 1000 + si + 1);
        const age = Math.max(17, Math.min(55, Math.round(mRec?.age ?? (21 + (sSeed % 22)))));
        const soul = mRec ? {
          id: mRec.id,
          name: mRec.name,
          age,
          sex: 'm',
          role: mRec.merc ? 'mercenary' : (mRec.role || 'soldier'),
          host: a.name,
          houseName: a.houseName || '',
          state: a.state,
        } : null;
        const look = lookOf(people, livery, sSeed, false, {
          skin: BOARD_ARMY_SKIN_TONES[(sSeed >>> 3) % BOARD_ARMY_SKIN_TONES.length],
          hair: BOARD_ARMY_HAIR_TONES[(sSeed >>> 7) % BOARD_ARMY_HAIR_TONES.length],
          face: [0.98 + ((sSeed & 15) / 15) * 0.06, 0.98 + (((sSeed >>> 4) & 15) / 15) * 0.06, 0.001, 0.98],
        });
        return {
          sSeed, personId, age, soul, look,
          scale: 0.96 + (((sSeed >>> 12) & 31) / 31) * 0.08,
        };
      };

      if (isIdleGarrison) {
        let siCursor = 0;

        // 1) Town Street Patrol Detachments (2-3 man armed squads marching in single file along sanitized town streets).
        for (let pi = 0; pi < patrolSoldierCount && siCursor < rankCount; pi++) {
          const routeIdx = Math.floor(pi / patrolSquadSize) % patrolUploads.length;
          const slotInSquad = pi % patrolSquadSize;
          const rt = patrolUploads[routeIdx];
          const fileSlotDist = slotInSquad * 1.68;
          const squadTimeOff = ((boardArmyHashU32(a.id || hi, 307 + routeIdx * 17) % 1000) / 1000) * 42.0;
          const wp0 = rt.waypoints[0];
          const { sSeed, personId, age, soul, look, scale } = makeSoldierBase(siCursor++);
          drawnSoldiers++;
          totalPatrolMen++;
          const rec = {
            hostId: a.id,
            hostName: a.name,
            houseName: a.houseName || '',
            state: a.state,
            x: wp0.x, y: wp0.y, z: wp0.z, yaw,
            baseX: wp0.x, baseY: wp0.y, baseZ: wp0.z, baseYaw: yaw,
            dydx: 0, dydz: 0,
            isMarching: false,
            motionMode: BOARD_ARMY_MODE.PATROL,
            patrolOrStance: 0,
            walk: 1.0,
            speedOrWalk: 1.22,
            walkSpeed: 1.22,
            time: squadTimeOff,
            walkTime: slotInSquad * 0.06, // Subtle squad step sync with natural human individuality
            wpStart: rt.start,
            wpCount: rt.count,
            wpTotalLen: rt.totalLen,
            fileSlotDist,
            identity: personId & 0x3fff,
            age,
            ...look,
            scale,
            soul,
            position: [wp0.x, wp0.y, wp0.z],
            visible: true,
            name: soul?.name || `Watchman of ${a.name}`,
            sex: 'm',
          };
          const init = evalBoardArmyMotion(rec, simTime, waypointsData);
          rec.x = init.x; rec.y = init.y; rec.z = init.z; rec.yaw = init.yaw;
          rec.position = [init.x, init.y, init.z];
          enlist(people, rec, false);
        }

        // 2) Parade-Ground 36s Tercio Drill Squad (synchronized march, Present Arms, Right-Face, Salute, counter-march).
        if (drillLane && drillSoldierCount > 0) {
          for (let di = 0; di < drillSoldierCount && siCursor < rankCount; di++) {
            const col = di % drillCols;
            const row = Math.floor(di / drillCols);
            const lateral = (col - (drillCols - 1) * 0.5) * drillColSpacing;
            const back = -row * drillRowSpacing;
            const sx = cx + dRightX * lateral + dFwdX * back;
            const sz = cz + dRightZ * lateral + dFwdZ * back;
            const sy = sampleGround(sx, sz);
            const { personId, age, soul, look, scale } = makeSoldierBase(siCursor++);
            if (sy <= 0.35) continue;
            drawnSoldiers++;
            totalDrillMen++;
            const dyFwd = (sampleGround(sx + dFwdX * drillLane.run, sz + dFwdZ * drillLane.run) - sy) / drillLane.run;
            enlist(people, {
              hostId: a.id,
              hostName: a.name,
              houseName: a.houseName || '',
              state: a.state,
              x: sx, y: sy, z: sz, yaw: drillLane.yaw,
              baseX: sx, baseY: sy, baseZ: sz, baseYaw: drillLane.yaw,
              dydx: dyFwd * dFwdX,
              dydz: dyFwd * dFwdZ,
              isMarching: false,
              motionMode: BOARD_ARMY_MODE.DRILL,
              patrolOrStance: drillLane.run,
              walk: 1.0,
              speedOrWalk: 1.24,
              walkSpeed: 1.24,
              time: hostDrillTimeOffset, // Shared squad drill clock for crisp military unison!
              walkTime: 0.0, // Lockstep foot cadence
              wpStart: 0, wpCount: 0, wpTotalLen: 0, fileSlotDist: 0,
              identity: personId & 0x3fff,
              age,
              ...look,
              scale,
              soul,
              position: [sx, sy, sz],
              visible: true,
              name: soul?.name || `Soldier of ${a.name}`,
              sex: 'm',
            }, false);
          }
        }

        // 3) Perimeter Watch Sentries (remaining garrison guards walking clear linear guard beats around the muster site).
        const remCount = rankCount - siCursor;
        for (let ri = 0; ri < remCount && siCursor < rankCount; ri++) {
          const { sSeed, personId, age, soul, look, scale } = makeSoldierBase(siCursor++);
          const ringAng = yaw + (ri / Math.max(1, remCount)) * Math.PI * 2 + 0.45;
          const ringR = drillLane ? (6.8 + (ri % 2) * 3.4) : (2.6 + (ri % 3) * 2.4);
          const rawSx = cx + Math.cos(ringAng) * ringR;
          const rawSz = cz + Math.sin(ringAng) * ringR;
          const [sx, sz] = pushClearOfObstacles(rawSx, rawSz, 1.8);
          const sy = sampleGround(sx, sz);
          if (sy <= 0.35) continue;
          drawnSoldiers++;
          const beat = findClearSentryBeat({ sx, sz, baseYaw: ringAng + Math.PI * 0.5, sampleGround, clearOfObstacles });
          let sMode = BOARD_ARMY_MODE.WATCH;
          let sYaw = ringAng;
          let sSpan = (sSeed & 1) ? 0.49 : 0.0;
          let sSpeed = 0.48;
          let sDyDx = 0, sDyDz = 0;
          if (beat) {
            totalSentryMen++;
            sMode = BOARD_ARMY_MODE.SENTRY;
            sYaw = beat.yaw;
            sSpan = beat.span;
            sSpeed = 1.10 + ((sSeed & 15) / 15) * 0.14;
            const bfx = Math.sin(beat.yaw), bfz = Math.cos(beat.yaw), h = beat.span * 0.5;
            const dyFwd = (sampleGround(sx + bfx * h, sz + bfz * h) - sampleGround(sx - bfx * h, sz - bfz * h)) / beat.span;
            sDyDx = dyFwd * bfx;
            sDyDz = dyFwd * bfz;
          }
          enlist(people, {
            hostId: a.id,
            hostName: a.name,
            houseName: a.houseName || '',
            state: a.state,
            x: sx, y: sy, z: sz, yaw: sYaw,
            baseX: sx, baseY: sy, baseZ: sz, baseYaw: sYaw,
            dydx: sDyDx, dydz: sDyDz,
            isMarching: false,
            motionMode: sMode,
            patrolOrStance: sSpan,
            walk: sMode > 0.25 ? 1.0 : 0.48,
            speedOrWalk: sSpeed,
            walkSpeed: sSpeed,
            time: (sSeed % 1000) * 0.037,
            walkTime: ((sSeed >>> 16) & 255) / 255,
            wpStart: 0, wpCount: 0, wpTotalLen: 0, fileSlotDist: 0,
            identity: personId & 0x3fff,
            age,
            ...look,
            scale,
            soul,
            position: [sx, sy, sz],
            visible: true,
            name: soul?.name || `Sentry of ${a.name}`,
            sex: 'm',
          }, false);
        }
      } else {
        // Active field march, chaotic rout scatter, or battle/siege formation (modulated by real C&C morale & fatigue).
        const isRouting = a.state === 'rout';
        const morale = Number.isFinite(a.morale) ? Math.max(0, Math.min(100, a.morale)) : 80;
        const fatigue = Number.isFinite(a.fatigue) ? Math.max(0, Math.min(100, a.fatigue)) : 10;
        const moraleLoss = Math.max(0, (60 - morale) / 60);
        const fatigue01 = fatigue / 100;
        const cols = isRouting ? 5 : isMarching ? 4 : Math.min(12, Math.max(6, Math.ceil(rankCount / 2)));
        const colSpacing = isRouting ? 2.65 : (isMarching ? 1.35 + moraleLoss * 0.45 : 1.45);
        const rowSpacing = isRouting ? 2.45 : (isMarching ? 1.55 + fatigue01 * 0.40 : 1.70);
        const posJitter = isRouting ? 2.15 : (0.24 + moraleLoss * 0.55 + fatigue01 * 0.35);
        const paceMul = isRouting ? 1.52 : Math.max(0.72, 1.0 - fatigue01 * 0.24 - moraleLoss * 0.10);

        for (let si = 0; si < rankCount; si++) {
          const col = si % cols;
          const row = Math.floor(si / cols);
          const lateral = (col - (cols - 1) * 0.5) * colSpacing;
          const back = -row * rowSpacing;
          const { sSeed, personId, age, soul, look, scale } = makeSoldierBase(si);
          const jitterX = (((sSeed & 255) / 255) - 0.5) * posJitter;
          const jitterZ = ((((sSeed >>> 8) & 255) / 255) - 0.5) * posJitter;
          const rawSx = cx + rightX * (lateral + jitterX) + fwdX * (back + jitterZ);
          const rawSz = cz + rightZ * (lateral + jitterX) + fwdZ * (back + jitterZ);
          const [sx, sz] = pushClearOfObstacles(rawSx, rawSz, 2.0);
          const sy = sampleGround(sx, sz);
          if (sy <= 0.35) continue;
          drawnSoldiers++;
          const yawSpread = isRouting ? 0.48 : (0.14 + moraleLoss * 0.20);
          const yawJitter = ((((sSeed >>> 20) & 31) / 31) - 0.5) * yawSpread;
          const soldierYaw = yaw + yawJitter;
          const sDyDx = isMarching ? (sampleGround(sx + 1.0, sz) - sampleGround(sx - 1.0, sz)) * 0.5 : 0;
          const sDyDz = isMarching ? (sampleGround(sx, sz + 1.0) - sampleGround(sx, sz - 1.0)) * 0.5 : 0;
          enlist(people, {
            hostId: a.id,
            hostName: a.name,
            houseName: a.houseName || '',
            state: a.state,
            morale,
            fatigue,
            x: sx, y: sy, z: sz, yaw: soldierYaw,
            baseX: sx, baseY: sy, baseZ: sz, baseYaw: soldierYaw,
            dydx: sDyDx, dydz: sDyDz,
            isMarching,
            motionMode: isMarching ? BOARD_ARMY_MODE.MARCH : BOARD_ARMY_MODE.WATCH,
            patrolOrStance: isRouting ? -1.0 : ((sSeed & 1) ? 0.49 : 0.0),
            walk: isMarching ? paceMul : 0.48,
            speedOrWalk: isMarching ? paceMul : 0.48,
            walkSpeed: isMarching ? 1.38 * paceMul : 0.0,
            time: (sSeed % 1000) * 0.023,
            walkTime: isRouting
              ? (((sSeed >>> 16) % 100) * 0.01)
              : (isMarching ? ((row * 0.14) + ((sSeed >>> 16) % 100) * 0.002) : (((sSeed >>> 16) & 255) / 255)),
            wpStart: 0, wpCount: 0, wpTotalLen: 0, fileSlotDist: 0,
            identity: personId & 0x3fff,
            age,
            ...look,
            scale,
            soul,
            position: [sx, sy, sz],
            visible: true,
            name: soul?.name || `Soldier of ${a.name}`,
            sex: 'm',
          }, false);
        }
      }

      hosts.push({
        id: a.id,
        name: a.name,
        house: a.house,
        houseName: a.houseName || '',
        state: a.state,
        standing: Boolean(a.standing),
        strength,
        horses: a.horses || 0,
        supply: a.supply || 0,
        x: cx, y: sampleGround(cx, cz), z: cz,
        yaw: drillYaw,
        drawnMen: rankCount,
        patrolRoutes: patrolUploads.length,
        drilling: Boolean(drillLane),
        commander: a.commander?.name || null,
      });
    }

    if (waypointCursor === 0) waypointsData[7] = 1.0;
    device.queue.writeBuffer(waypointsBuf, 0, waypointsData, 0, Math.max(8, waypointCursor * 4));

    soldierBatch.people = soldiers;
    captainBatch.people = commanders;
    soldierBatch.dirty = true;
    captainBatch.dirty = true;
    for (const archetype of nativeBatches.keys()) if (!natives.has(archetype)) natives.set(archetype, []);
    for (const [archetype, men] of natives) {
      const entry = nativeBatchFor(archetype);
      entry.waiting = men;
      if (entry.batch) { entry.batch.people = men; entry.batch.dirty = true; }
    }
    hostRecords = hosts;
    summary = {
      day: snapshot?.day ?? 0,
      war: Boolean(snapshot?.war),
      feuds: Array.isArray(snapshot?.feuds) ? snapshot.feuds.length : 0,
      armiesCount: hosts.length,
      totalStrength,
      drawnSoldiers,
      drawnCommanders,
      patrolMen: totalPatrolMen,
      drillMen: totalDrillMen,
      sentryMen: totalSentryMen,
      hosts,
    };
  }

  function uploadActors(batch) {
    const n = batch.people.length;
    for (let i = 0; i < n; i++) {
      const p = batch.people[i];
      const off = i * CREW_ACTOR_FLOATS;
      boardArmyWriteTransform(batch.actors, off, p.x, p.y, p.z, p.yaw, p.scale);
      batch.actors[off + 16] = p.shirt[0];
      batch.actors[off + 17] = p.shirt[1];
      batch.actors[off + 18] = p.shirt[2];
      batch.actors[off + 19] = 0; // visible, unwounded
      batch.actors[off + 20] = p.trousers[0];
      batch.actors[off + 21] = p.trousers[1];
      batch.actors[off + 22] = p.trousers[2];
      batch.actors[off + 23] = 4; // Shoulder Arms baseline (updated every frame on GPU by BOARD_ARMY_STEP_WGSL)
      batch.actors[off + 24] = p.skin[0];
      batch.actors[off + 25] = p.skin[1];
      batch.actors[off + 26] = p.skin[2];
      batch.actors[off + 27] = 0; // male body
      batch.actors[off + 28] = p.hair[0];
      batch.actors[off + 29] = p.hair[1];
      batch.actors[off + 30] = p.hair[2];
      batch.actors[off + 31] = (p.mask ?? 0) / DRESS_MASK_SCALE;
      batch.actors[off + 32] = p.face[0];
      batch.actors[off + 33] = p.face[1];
      batch.actors[off + 34] = p.face[2];
      batch.actors[off + 35] = packCrewFaceW(p.face[3], p.compMask ?? 0, Boolean(p.indigenous));

      // Upload immutable 16-float GPU seed record once per formation rebuild.
      const sOff = i * BOARD_ARMY_SEED_FLOATS;
      batch.seeds[sOff + 0] = p.baseX;
      batch.seeds[sOff + 1] = p.baseY ?? p.y;
      batch.seeds[sOff + 2] = p.baseZ;
      batch.seeds[sOff + 3] = p.baseYaw ?? p.yaw;
      batch.seeds[sOff + 4] = p.scale;
      batch.seeds[sOff + 5] = p.motionMode ?? (p.isMarching ? 1 : 0);
      batch.seeds[sOff + 6] = p.time;
      batch.seeds[sOff + 7] = p.walkTime;
      batch.seeds[sOff + 8] = p.dydx ?? 0;
      batch.seeds[sOff + 9] = p.dydz ?? 0;
      batch.seeds[sOff + 10] = p.speedOrWalk ?? p.walk ?? 1.15;
      batch.seeds[sOff + 11] = p.patrolOrStance ?? 0;
      batch.seeds[sOff + 12] = p.wpStart ?? 0;
      batch.seeds[sOff + 13] = p.wpCount ?? 0;
      batch.seeds[sOff + 14] = p.wpTotalLen ?? 0;
      batch.seeds[sOff + 15] = p.fileSlotDist ?? 0;
      batch.orderWords[i] = (((p.identity + 1) << CREW_CONTINUUM_IDENTITY_SHIFT)
        | ((p.age & 127) << CREW_CONTINUUM_AGE_SHIFT)
        | (p.hostId === 0 ? CREW_CONTINUUM_ORDER_IMPORTANT : 0)) >>> 0;
    }
    if (n > 0) {
      device.queue.writeBuffer(batch.actor, 0, batch.actors, 0, n * CREW_ACTOR_FLOATS);
      device.queue.writeBuffer(batch.seedBuf, 0, batch.seeds, 0, n * BOARD_ARMY_SEED_FLOATS);
      device.queue.writeBuffer(batch.cut.orders, 0, batch.orderWords, 0, Math.max(4, n));
    }
    device.queue.writeBuffer(batch.countedBuf, 0, new Uint32Array([n, 1, 1, 0]));
    batch.dirty = false;
  }

  // No range switch: a host however far is posed and offered to the one cut, which thins it below a pixel.
  function stepBatch(batch) {
    const n = batch.people.length;
    if (!n) {
      batch.activeCount = 0;
      batch.clip.setGpuDriven(0);
      batch.cut.update(0, undefined, false);
      return false;
    }
    if (batch.dirty) uploadActors(batch);
    batch.activeCount = n;
    batch.stepCfg[0] = simTime;
    batch.stepCfg[1] = batch.idleRate;
    batch.stepCfg[2] = batch.walkRate;
    batch.stepCfg[3] = n;
    device.queue.writeBuffer(batch.stepCfgBuf, 0, batch.stepCfg);
    batch.clip.setGpuDriven(n);
    batch.cut.update(n, undefined, true);
    return true;
  }

  return {
    get state() { return summary; },
    get hosts() { return hostRecords; },
    setArmies(snapshot, opts = {}) {
      if (destroyed) return;
      buildFormations(snapshot, opts);
    },
    update(dt, camera = null, worldOffset = null) {
      if (destroyed) return;
      if (Number.isFinite(dt) && dt > 0) simTime += dt;
      if (worldOffset) {
        const nx = worldOffset.x ?? 0, nz = worldOffset.z ?? 0;
        if (nx !== worldOffsetX || nz !== worldOffsetZ) {
          worldOffsetX = nx; worldOffsetZ = nz;
          hullData[16] = nx; hullData[17] = 0; hullData[18] = nz;
          device.queue.writeBuffer(hullUBO, 0, hullData);
        }
      }
      let any = false;
      for (const batch of batches()) any = stepBatch(batch) || any;
      drawEnabled = any;
    },
    encodePose(pass) {
      if (destroyed || !drawEnabled) return;
      pass.setPipeline(stepPipeline);
      const all = batches();
      for (const batch of all) {
        if (!batch.activeCount) continue;
        pass.setBindGroup(0, batch.stepGroup);
        pass.dispatchWorkgroups(Math.ceil(batch.activeCount / 64));
      }
      for (const batch of all) if (batch.activeCount) batch.clip.encode(pass);
      for (const batch of all) batch.cut.encodeSelect(pass);
    },
    draw(pass) {
      if (destroyed || !drawEnabled) return;
      for (const batch of batches()) batch.cut.drawOpaque(pass);
    },
    drawShadow(pass) {
      if (destroyed || !drawEnabled) return;
      for (const batch of batches()) batch.cut.drawShadow(pass);
    },
    drawSubmerged(pass, above = false) {
      if (destroyed || !drawEnabled) return;
      for (const batch of batches()) batch.cut.drawSubmerged(pass, above);
    },
    continuumDraws() {
      if (destroyed || !drawEnabled) return [];
      return batches().flatMap((batch) => batch.cut.continuumDraws());
    },
    locate() {
      const liveOf = (p) => {
        const cur = evalBoardArmyMotion(p, simTime, waypointsData);
        p.x = cur.x; p.y = cur.y; p.z = cur.z; p.yaw = cur.yaw;
        p.position[0] = cur.x; p.position[1] = cur.y; p.position[2] = cur.z;
        p.dutyLabel = cur.dutyLabel;
        p.drillCode = cur.drillCode;
        return p;
      };
      return [captainBatch, soldierBatch, ...batches().slice(2)].flatMap((batch) => batch.people.map(liveOf));
    },
    destroy() {
      destroyed = true;
      drawEnabled = false;
      hullUBO.destroy();
      dryMoisture.destroy();
      waypointsBuf.destroy();
      if (!shared?.captainTexture) captainTexture.destroy();
      for (const b of batches()) {
        b.clip.destroy();
        b.cut.destroy();
        b.bones.destroy();
        b.actor.destroy();
        b.seedBuf.destroy();
        b.countedBuf.destroy();
        b.stepCfgBuf.destroy();
        b.clipDurBuf.destroy();
      }
    },
  };
}
