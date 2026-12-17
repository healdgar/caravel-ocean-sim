// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unified 3D Real-World Physics Core for Waterworld, adapting verified SI conservation math from
// pixel-chemist Core v2 (mechanicsV2.ts exact momentum-conserving rigid impact + First Law heat,
// acousticsV2.ts acoustic impedance & shockwave overpressure, and megamech.ts spring-damper foot
// contact & Verlet rope tension coupling) directly into Waterworld's 3D metric coordinate frame.
//
// Coordinate conventions (waterworld-3d):
//   - World / Hull local: right-handed, +X starboard, +Y up (m), -Z bow, +Z stern.
//   - Units: strict SI (metres, kilograms, seconds, Newtons, Joules, Pascals).

export const WORLD_GRAVITY_MPS2 = 9.80665;
export const AIR_DENSITY_KG_M3 = 1.225;
export const AIR_SOUND_SPEED_MPS = 343.0;
export const AIR_ACOUSTIC_IMPEDANCE = AIR_DENSITY_KG_M3 * AIR_SOUND_SPEED_MPS; // Z = rho * c (~420.175 Pa·s/m)
export const DECK_FRICTION_DRY = 0.78;
export const DECK_FRICTION_WET = 0.52;
export const COBBLE_FRICTION = 0.85;

const physClamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

/**
 * Exact 3D momentum-conserving rigid-body collision impulse (ported from pixel-chemist Core v2
 * `resolveRigidImpact`). Strictly conserves total linear momentum pA + pB and accounts for exact
 * inelastic kinetic energy converted into thermal enthalpy at contact:
 *   KE_before === KE_after + heatDepositedJ
 *
 * @param {{ x:number, y:number, z:number, vx:number, vy:number, vz:number, massKg:number, restitution:number }} a
 * @param {{ x:number, y:number, z:number, vx:number, vy:number, vz:number, massKg:number, restitution:number } | null} b
 * @param {[number, number, number]} normal Unit normal pointing from A toward B.
 * @returns {{ impulseNs: number, deltaKineticJ: number, heatDepositedJ: number }}
 */
export function resolveRigidImpact3D(a, b, normal) {
  const nx0 = normal[0], ny0 = normal[1], nz0 = normal[2];
  const len = Math.hypot(nx0, ny0, nz0);
  if (!(len > 1e-12) || !(a?.massKg > 0)) {
    return { impulseNs: 0, deltaKineticJ: 0, heatDepositedJ: 0 };
  }
  const nx = nx0 / len, ny = ny0 / len, nz = nz0 / len;
  const invMA = 1 / a.massKg;
  const invMB = b && b.massKg > 0 ? 1 / b.massKg : 0;
  const invMSum = invMA + invMB;

  const rvx = (b ? b.vx : 0) - a.vx;
  const rvy = (b ? b.vy : 0) - a.vy;
  const rvz = (b ? b.vz : 0) - a.vz;
  const velAlongNormal = rvx * nx + rvy * ny + rvz * nz;

  // Already separating along contact normal.
  if (velAlongNormal >= 0) {
    return { impulseNs: 0, deltaKineticJ: 0, heatDepositedJ: 0 };
  }

  const keBefore =
    0.5 * a.massKg * (a.vx * a.vx + a.vy * a.vy + a.vz * a.vz) +
    (b ? 0.5 * b.massKg * (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz) : 0);

  const e = b ? Math.min(a.restitution ?? 0, b.restitution ?? 0) : (a.restitution ?? 0);
  const j = (-(1 + e) * velAlongNormal) / invMSum;

  a.vx -= j * invMA * nx;
  a.vy -= j * invMA * ny;
  a.vz -= j * invMA * nz;
  if (b) {
    b.vx += j * invMB * nx;
    b.vy += j * invMB * ny;
    b.vz += j * invMB * nz;
  }

  const keAfter =
    0.5 * a.massKg * (a.vx * a.vx + a.vy * a.vy + a.vz * a.vz) +
    (b ? 0.5 * b.massKg * (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz) : 0);

  const deltaKineticJ = Math.max(0, keBefore - keAfter);
  return {
    impulseNs: j,
    deltaKineticJ,
    heatDepositedJ: deltaKineticJ,
  };
}

/**
 * Acoustic cannon-blast shockwave impulse (adapted from pixel-chemist acousticsV2.ts acoustic
 * impedance Z = rho * c and spherical overpressure decay). Computes physical impulse vector (N·s)
 * delivered to a standing human torso of projected area `bodyAreaM2` at distance r from a firing gun.
 */
export function computeAcousticBlastImpulse(sourcePos, targetPos, chargeKg = 1.6, bodyAreaM2 = 0.55) {
  const dx = targetPos[0] - sourcePos[0];
  const dy = targetPos[1] - sourcePos[1];
  const dz = targetPos[2] - sourcePos[2];
  const dist = Math.hypot(dx, dy, dz);
  if (!(dist > 1e-4) || !(chargeKg > 0)) {
    return { impulse: [0, 0, 0], overpressurePa: 0, specificImpulsePaS: 0 };
  }
  // Black-powder TNT-equivalence (~0.55) Hopkinson-Cranz scaled distance Z_s = r / W^(1/3)
  const wEq = Math.max(0.05, chargeKg * 0.55);
  const scaledR = Math.max(0.45, dist / Math.cbrt(wEq));
  // Positive-phase peak overpressure (Pa) and duration (s) calibrated for 1550s smoothbore muzzle blast
  const overpressurePa = Math.min(48000, 18500 / (scaledR * scaledR) + 4200 / scaledR);
  const positiveDurationS = 0.0045 * Math.cbrt(wEq) * Math.min(2.5, 0.7 + 0.25 * scaledR);
  // Acoustic particle-velocity / reflected-pressure impulse transfer (Friedlander waveform integral ~ 0.38 * P_peak * t+)
  const specificImpulsePaS = 0.38 * overpressurePa * positiveDurationS;
  const totalImpulseNs = specificImpulsePaS * bodyAreaM2;
  const invD = 1 / dist;
  return {
    impulse: [dx * invD * totalImpulseNs, dy * invD * totalImpulseNs * 0.35, dz * invD * totalImpulseNs],
    overpressurePa,
    specificImpulsePaS,
  };
}

/**
 * Exact 3D non-inertial hull-frame gravity + d'Alembert inertial acceleration at hull-local station
 * `posLocal = [rx, ry, rz]` (metres above design waterline) under Waterworld's real `boat` state.
 *
 * Matches `boatRotate` (js/boat.js):
 *   +roll lifts +X (starboard) up, tilting ship +Y toward -X (port).
 *   +pitch lifts -Z (bow) up, tilting ship +Y toward +Z (stern).
 * World-up in hull axes:
 *   u_up = (+sin(roll), cos(roll) * cos(pitch), -cos(roll) * sin(pitch))
 * World gravity in hull axes:
 *   g_hull = -WORLD_GRAVITY_MPS2 * u_up
 * Effective felt acceleration (gravity minus deck station acceleration):
 *   g_eff = g_hull - a_station
 */
export function computeShipInertialAcceleration(boat, posLocal, prevRates = null, dt = 1 / 60) {
  if (!boat) {
    return {
      gEffHull: [0, -WORLD_GRAVITY_MPS2, 0],
      uBalanceHull: [0, 1, 0],
      deckAccelHull: [0, 0, 0],
      vertGLoad: 0,
      rollAccel: 0,
      pitchAccel: 0,
      heaveAccel: 0,
      swayAccel: 0,
      rollRate: 0,
      pitchRate: 0,
      yawRate: 0,
      heaveVel: 0,
    };
  }
  const safeDt = Math.max(0.004, Number.isFinite(dt) ? dt : 1 / 60);
  const invDt = 1 / safeDt;

  const roll = boat.roll ?? 0;
  const pitch = boat.pitch ?? 0;
  const rollRate = boat.rollVelocity ?? 0;
  const pitchRate = boat.pitchVelocity ?? 0;
  const yawRate = boat.yawRate ?? 0;
  const heaveVel = boat.heaveVelocity ?? 0;
  const leewayVel = boat.leewayVelocity ?? 0;
  const rawSurgeAccel = physClamp(boat.surgeAcceleration ?? 0, -6, 6);

  const prevRollRate = prevRates?.rollRate ?? rollRate;
  const prevPitchRate = prevRates?.pitchRate ?? pitchRate;
  const prevHeaveVel = prevRates?.heaveVel ?? heaveVel;
  const prevLeewayVel = prevRates?.leewayVel ?? leewayVel;

  const rawRollAccel = physClamp((rollRate - prevRollRate) * invDt, -3.5, 3.5);
  const rawPitchAccel = physClamp((pitchRate - prevPitchRate) * invDt, -2.2, 2.2);
  const rawHeaveAccel = physClamp((heaveVel - prevHeaveVel) * invDt, -4.5, 4.5);
  const rawSwayAccel = physClamp((leewayVel - prevLeewayVel) * invDt, -3.0, 3.0);

  // Physical wooden-hull inertia filter (tau=0.14s): suppresses discrete async GPU wave-probe readback
  // differentiation impulses while preserving true 4-7s swell & hurricane feel for Captain & Deck Crew!
  const filtA = prevRates ? (1 - Math.exp(-safeDt / 0.14)) : 1;
  const rollAccel = prevRates && Number.isFinite(prevRates.rollAccel)
    ? prevRates.rollAccel + (rawRollAccel - prevRates.rollAccel) * filtA : rawRollAccel;
  const pitchAccel = prevRates && Number.isFinite(prevRates.pitchAccel)
    ? prevRates.pitchAccel + (rawPitchAccel - prevRates.pitchAccel) * filtA : rawPitchAccel;
  const heaveAccel = prevRates && Number.isFinite(prevRates.heaveAccel)
    ? prevRates.heaveAccel + (rawHeaveAccel - prevRates.heaveAccel) * filtA : rawHeaveAccel;
  const swayAccel = prevRates && Number.isFinite(prevRates.swayAccel)
    ? prevRates.swayAccel + (rawSwayAccel - prevRates.swayAccel) * filtA : rawSwayAccel;
  const surgeAccel = prevRates && Number.isFinite(prevRates.surgeAccel)
    ? prevRates.surgeAccel + (rawSurgeAccel - prevRates.surgeAccel) * filtA : rawSurgeAccel;

  if (prevRates) {
    prevRates.rollRate = rollRate;
    prevRates.pitchRate = pitchRate;
    prevRates.heaveVel = heaveVel;
    prevRates.leewayVel = leewayVel;
    prevRates.rollAccel = rollAccel;
    prevRates.pitchAccel = pitchAccel;
    prevRates.heaveAccel = heaveAccel;
    prevRates.swayAccel = swayAccel;
    prevRates.surgeAccel = surgeAccel;
  }

  const rx = posLocal?.[0] ?? 0;
  const ry = posLocal?.[1] ?? 1.5;
  const rz = posLocal?.[2] ?? 0;

  // Euler + centripetal + linear hull station acceleration in hull axes (bounded to realistic seakeeping envelopes).
  const ax = physClamp(-ry * rollAccel - rx * (rollRate * rollRate + yawRate * yawRate) + swayAccel, -4.2, 4.2);
  const ay = physClamp(heaveAccel + rx * rollAccel - rz * pitchAccel, -3.8, 5.5);
  const az = physClamp(ry * pitchAccel - rz * (pitchRate * pitchRate + yawRate * yawRate) - surgeAccel, -4.2, 4.2);

  const sr = Math.sin(roll), cr = Math.cos(roll);
  const sp = Math.sin(pitch), cp = Math.cos(pitch);
  const upX = sr;
  const upY = cr * cp;
  const upZ = -cr * sp;

  // Felt effective gravity vector in hull-local space (m/s^2): pushes body down and laterally.
  const gx = -WORLD_GRAVITY_MPS2 * upX - ax;
  const gy = -WORLD_GRAVITY_MPS2 * upY - ay;
  const gz = -WORLD_GRAVITY_MPS2 * upZ - az;

  // Equilibrium lean direction (opposite to felt gravity, normalized in units of g).
  const bx = upX + physClamp(ax / WORLD_GRAVITY_MPS2, -0.55, 0.55);
  const by = Math.max(0.25, upY + physClamp(ay / WORLD_GRAVITY_MPS2, -0.45, 0.65));
  const bz = upZ + physClamp(az / WORLD_GRAVITY_MPS2, -0.50, 0.50);

  return {
    gEffHull: [gx, gy, gz],
    uBalanceHull: [bx, by, bz],
    deckAccelHull: [ax, ay, az],
    vertGLoad: ay,
    rollAccel,
    pitchAccel,
    heaveAccel,
    swayAccel,
    rollRate,
    pitchRate,
    yawRate,
    heaveVel,
  };
}

/**
 * Transform a 3D hull-local vector into actor-local axes (inverse of actor yaw rotation).
 * Matches `poseHullPoint` / `stepCrewPhysicsState`:
 *   hullX = c*actorX + s*actorZ, hullZ = -s*actorX + c*actorZ
 *   => actorX = c*hullX - s*hullZ, actorZ = s*hullX + c*hullZ
 */
export function hullVecToActorLocal(vecHull, yaw) {
  const c = Math.cos(yaw ?? 0), s = Math.sin(yaw ?? 0);
  return [
    c * vecHull[0] - s * vecHull[2],
    vecHull[1],
    s * vecHull[0] + c * vecHull[2],
  ];
}

export function actorLocalVecToHull(vecActor, yaw) {
  const c = Math.cos(yaw ?? 0), s = Math.sin(yaw ?? 0);
  return [
    c * vecActor[0] + s * vecActor[2],
    vecActor[1],
    -s * vecActor[0] + c * vecActor[2],
  ];
}

/**
 * 3D Verlet Rope Engine (3D SI generalization of pixel-chemist `megamech.ts` / `kinematics.ts`
 * `makeRope` + `stepRope`). Physically couples a ship rigging anchor (halyard block, tack eye,
 * sheet lead) to a sailor's hands under gravity + real aerodynamic sail tension (`tensionN`),
 * returning the reaction force `handForceN` that tugs back on the sailor's arms and torso!
 */
export function createVerletRope3D(anchor, handPos, nodeCount = 7, totalLength = null, massPerNode = 0.22) {
  const n = Math.max(3, nodeCount | 0);
  const dx = handPos[0] - anchor[0], dy = handPos[1] - anchor[1], dz = handPos[2] - anchor[2];
  const dist = Math.max(0.25, Math.hypot(dx, dy, dz));
  const len = totalLength != null ? Math.max(0.25, totalLength) : dist;
  const segLen = len / (n - 1);
  const pos = new Float64Array(n * 3);
  const prev = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const x = anchor[0] + dx * t;
    const y = anchor[1] + dy * t;
    const z = anchor[2] + dz * t;
    pos[i * 3] = prev[i * 3] = x;
    pos[i * 3 + 1] = prev[i * 3 + 1] = y;
    pos[i * 3 + 2] = prev[i * 3 + 2] = z;
  }
  return {
    nodeCount: n,
    segLen,
    totalLength: len,
    massPerNode,
    pos,
    prev,
    handForceN: [0, 0, 0],
    tensionN: 0,
  };
}

/**
 * Step a 3D Verlet rope one physics substep, anchoring node 0 at `anchor` (rigging block/belay)
 * and node N-1 at the sailor's `handPos`, with live aerodynamic sail tension `sailTensionN` pulling
 * along the line away from the sailor. Returns reaction force `handForceN` (N) acting ON the hand.
 */
export function stepVerletRope3D(rope, anchor, handPos, gEff, sailTensionN = 120, dt = 1 / 120, iterations = 6) {
  const n = rope.nodeCount;
  const pos = rope.pos;
  const prev = rope.prev;
  const segLen = rope.segLen;
  const dt2 = dt * dt;
  const damp = 0.992;

  // Pin endpoints
  pos[0] = prev[0] = anchor[0];
  pos[1] = prev[1] = anchor[1];
  pos[2] = prev[2] = anchor[2];

  // Integrate interior Verlet nodes under felt gravity
  for (let i = 1; i < n - 1; i++) {
    const o = i * 3;
    const x = pos[o], y = pos[o + 1], z = pos[o + 2];
    const vx = (x - prev[o]) * damp;
    const vy = (y - prev[o + 1]) * damp;
    const vz = (z - prev[o + 2]) * damp;
    prev[o] = x; prev[o + 1] = y; prev[o + 2] = z;
    pos[o] = x + vx + gEff[0] * dt2;
    pos[o + 1] = y + vy + gEff[1] * dt2;
    pos[o + 2] = z + vz + gEff[2] * dt2;
  }

  // Last node tracks the sailor's gripped hand
  const last = (n - 1) * 3;
  pos[last] = prev[last] = handPos[0];
  pos[last + 1] = prev[last + 1] = handPos[1];
  pos[last + 2] = prev[last + 2] = handPos[2];

  // Distance constraint projection (XPBD/Verlet)
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n - 1; i++) {
      const a = i * 3, b = (i + 1) * 3;
      const dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1], dz = pos[b + 2] - pos[a + 2];
      const d = Math.hypot(dx, dy, dz) || 1e-9;
      const err = (d - segLen) / d;
      const pinA = i === 0;
      const pinB = i + 1 === n - 1;
      if (pinA && pinB) continue;
      if (pinA) {
        pos[b] -= dx * err; pos[b + 1] -= dy * err; pos[b + 2] -= dz * err;
      } else if (pinB) {
        pos[a] += dx * err; pos[a + 1] += dy * err; pos[a + 2] += dz * err;
      } else {
        const half = 0.5 * err;
        pos[a] += dx * half; pos[a + 1] += dy * half; pos[a + 2] += dz * half;
        pos[b] -= dx * half; pos[b + 1] -= dy * half; pos[b + 2] -= dz * half;
      }
    }
  }

  // Compute physical line tangent entering the hand (from hand toward penultimate node / rigging block)
  const pen = (n - 2) * 3;
  let tx = pos[pen] - pos[last];
  let ty = pos[pen + 1] - pos[last + 1];
  let tz = pos[pen + 2] - pos[last + 2];
  let tLen = Math.hypot(tx, ty, tz);
  if (tLen < 1e-6) {
    tx = anchor[0] - handPos[0];
    ty = anchor[1] - handPos[1];
    tz = anchor[2] - handPos[2];
    tLen = Math.hypot(tx, ty, tz) || 1;
  }
  tx /= tLen; ty /= tLen; tz /= tLen;

  // Elastic stretch tension beyond slack length + active aerodynamic sail pull along the fall
  const chord = Math.hypot(anchor[0] - handPos[0], anchor[1] - handPos[1], anchor[2] - handPos[2]);
  const stretch = Math.max(0, chord - rope.totalLength);
  const tautness = physClamp((chord - rope.totalLength * 0.82) / Math.max(0.15, rope.totalLength * 0.18), 0.15, 1.0);
  const elasticN = stretch * 2400; // Hemp hawser axial stiffness (softened for 120 Hz explicit stability)
  const totalTension = physClamp(sailTensionN * tautness + elasticN, 0, 520);

  rope.tensionN = totalTension;
  rope.handForceN[0] = tx * totalTension;
  rope.handForceN[1] = ty * totalTension;
  rope.handForceN[2] = tz * totalTension;
  return rope.handForceN;
}

/**
 * 3D Spring-Damper Compliant Foot-Sole Contact with Coulomb Friction Cone (3D SI upgrade of
 * pixel-chemist `megamech.ts` spring leg support `F = -kx - cv`). Evaluates normal & tangential
 * contact force (N) for one anatomical sole contact point (heel or metatarsal ball) against a
 * real curved/sloped deck or cobblestone surface.
 */
export function solveCompliantFootContact3D(
  contactPos,
  contactVel,
  surfaceY,
  surfaceNormal,
  mu = DECK_FRICTION_DRY,
  bodyMassKg = 76,
  pointsPerFoot = 4,
) {
  const pen = surfaceY - contactPos[1];
  if (pen <= 0) {
    return { fx: 0, fy: 0, fz: 0, fn: 0, inContact: false, slipping: false, penetration: 0 };
  }
  const nx = surfaceNormal[0], ny = surfaceNormal[1], nz = surfaceNormal[2];
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const ux = nx / nLen, uy = ny / nLen, uz = nz / nLen;

  // Calibrated spring-damper so 2 feet (8 contact points) sag ~1.2 cm statically under 1g (like leather boot sole + plantar pad).
  const kNormal = (bodyMassKg * WORLD_GRAVITY_MPS2) / (0.012 * pointsPerFoot * 2);
  const cNormal = 2.0 * 0.72 * Math.sqrt(kNormal * (bodyMassKg / (pointsPerFoot * 2)));

  const vn = contactVel[0] * ux + contactVel[1] * uy + contactVel[2] * uz;
  const fn = Math.max(0, kNormal * pen - cNormal * vn);
  if (fn <= 0) {
    return { fx: 0, fy: 0, fz: 0, fn: 0, inContact: false, slipping: false, penetration: pen };
  }

  // Tangential slip velocity along the deck plane
  const vtx = contactVel[0] - vn * ux;
  const vty = contactVel[1] - vn * uy;
  const vtz = contactVel[2] - vn * uz;
  const vtMag = Math.hypot(vtx, vty, vtz);

  // Viscous-regularized Coulomb friction cone: |F_t| <= mu * F_n
  const kFric = 320 * (bodyMassKg / 76) / pointsPerFoot;
  const maxFt = mu * fn;
  let ftx = -kFric * vtx;
  let fty = -kFric * vty;
  let ftz = -kFric * vtz;
  const ftMag = Math.hypot(ftx, fty, ftz);
  let slipping = false;
  if (ftMag > maxFt && ftMag > 1e-9) {
    const s = maxFt / ftMag;
    ftx *= s; fty *= s; ftz *= s;
    slipping = vtMag > 0.04;
  }

  return {
    fx: fn * ux + ftx,
    fy: fn * uy + fty,
    fz: fn * uz + ftz,
    fn,
    inContact: true,
    slipping,
    penetration: pen,
  };
}

// ============================================================================
// 14-Node / 206-Bone Articulated Contact Dynamics & Newtonian Actuator Core
// ============================================================================
// Anatomical body clusters mapping all 206 adult human bones (BodyParts3D v4.0)
// onto De Leva (1996) SI segment mass fractions (sum = 1.0000, bone count = 206 + 28 teeth).
// Actor-local convention (matches js/crew-physics.js & js/wgsl/crew-solve.js):
//   +X = actor left, +Y = up, +Z = actor forward (chest facing).
export const ARTICULATED_NODE_COUNT = 14;
export const ARTICULATED_NODE = Object.freeze({
  PELVIS: 0,
  LUMBAR: 1,
  THORAX: 2,
  HEAD: 3,
  SHOULDER_L: 4,
  ELBOW_L: 5,
  HAND_L: 6,
  SHOULDER_R: 7,
  ELBOW_R: 8,
  HAND_R: 9,
  KNEE_L: 10,
  FOOT_L: 11,
  KNEE_R: 12,
  FOOT_R: 13,
});

export const ARTICULATED_BODY_NODES = Object.freeze([
  { id: 'pelvis',     massFrac: 0.1420, radius: 0.148, bones: 4,  rest: [ 0.000, 0.890,  0.000] },
  { id: 'lumbar',     massFrac: 0.1180, radius: 0.138, bones: 5,  rest: [ 0.000, 1.110,  0.010] },
  { id: 'thorax',     massFrac: 0.1550, radius: 0.152, bones: 37, rest: [ 0.000, 1.340,  0.020] },
  { id: 'head',       massFrac: 0.0720, radius: 0.110, bones: 36, rest: [ 0.000, 1.620,  0.030] },
  { id: 'shoulderL',  massFrac: 0.0240, radius: 0.082, bones: 2,  rest: [ 0.180, 1.390,  0.010] },
  { id: 'elbowL',     massFrac: 0.0250, radius: 0.062, bones: 1,  rest: [ 0.230, 1.120,  0.050] },
  { id: 'handL',      massFrac: 0.0180, radius: 0.054, bones: 29, rest: [ 0.265, 0.865,  0.115] },
  { id: 'shoulderR',  massFrac: 0.0240, radius: 0.082, bones: 2,  rest: [-0.180, 1.390,  0.010] },
  { id: 'elbowR',     massFrac: 0.0250, radius: 0.062, bones: 1,  rest: [-0.230, 1.120,  0.050] },
  { id: 'handR',      massFrac: 0.0180, radius: 0.054, bones: 29, rest: [-0.265, 0.865,  0.115] },
  { id: 'kneeL',      massFrac: 0.1220, radius: 0.095, bones: 2,  rest: [ 0.105, 0.480,  0.030] },
  { id: 'footL',      massFrac: 0.0675, radius: 0.070, bones: 28, rest: [ 0.110, 0.060,  0.000] },
  { id: 'kneeR',      massFrac: 0.1220, radius: 0.095, bones: 2,  rest: [-0.105, 0.480,  0.030] },
  { id: 'footR',      massFrac: 0.0675, radius: 0.070, bones: 28, rest: [-0.110, 0.060,  0.000] },
]);

// Distance constraints: [nodeA, nodeB, minLen, maxLen, stiffness]
// Primary bone segments enforce exact rest lengths; torso/girdle braces preserve ribcage volume.
export const ARTICULATED_BODY_LINKS = Object.freeze([
  // Primary skeletal bone chains (rigid lengths)
  [0, 1, 0.215, 0.225, 0.92],  // pelvis - lumbar
  [1, 2, 0.225, 0.235, 0.92],  // lumbar - thorax
  [2, 3, 0.275, 0.285, 0.90],  // thorax - head
  [2, 4, 0.180, 0.195, 0.92],  // thorax - shoulderL (clavicle)
  [2, 7, 0.180, 0.195, 0.92],  // thorax - shoulderR (clavicle)
  [4, 7, 0.345, 0.375, 0.92],  // shoulderL - shoulderR (pectoral span)
  [4, 5, 0.272, 0.282, 0.94],  // humerus L
  [5, 6, 0.260, 0.270, 0.94],  // radius/ulna L
  [7, 8, 0.272, 0.282, 0.94],  // humerus R
  [8, 9, 0.260, 0.270, 0.94],  // radius/ulna R
  [0, 10, 0.418, 0.432, 0.94], // femur L
  [10, 11, 0.415, 0.428, 0.94],// tibia/fibula L
  [0, 12, 0.418, 0.432, 0.94], // femur R
  [12, 13, 0.415, 0.428, 0.94],// tibia/fibula R
  // Structural ribcage, spinal curvature & neck braces (range bounds)
  [0, 2, 0.380, 0.455, 0.65],  // pelvis - thorax spine length bound
  [1, 4, 0.295, 0.365, 0.60],  // lumbar - shoulderL ribcage brace
  [1, 7, 0.295, 0.365, 0.60],  // lumbar - shoulderR ribcage brace
  [0, 4, 0.460, 0.565, 0.45],  // pelvis - shoulderL oblique torso bound
  [0, 7, 0.460, 0.565, 0.45],  // pelvis - shoulderR oblique torso bound
  [1, 3, 0.440, 0.515, 0.55],  // lumbar - head neck/thorax bend bound
  [4, 3, 0.235, 0.345, 0.50],  // shoulderL - head lateral neck limit
  [7, 3, 0.235, 0.345, 0.50],  // shoulderR - head lateral neck limit
  // Anatomical minimum clearances (prevent joint collapse / extreme hyperflexion)
  [4, 6, 0.140, 0.552, 0.55],  // shoulderL - handL (elbow flexion <= 145 deg)
  [7, 9, 0.140, 0.552, 0.55],  // shoulderR - handR
  [0, 11, 0.260, 0.855, 0.55], // pelvis - footL (knee flexion <= 140 deg)
  [0, 13, 0.260, 0.855, 0.55], // pelvis - footR
]);

// Non-adjacent self-collision pairs: [nodeA, nodeB, extraMargin]
const ARTICULATED_SELF_PAIRS = Object.freeze([
  [10, 12, 0.02], // kneeL - kneeR
  [11, 13, 0.01], // footL - footR
  [6, 0, 0.01],   // handL - pelvis
  [6, 2, 0.01],   // handL - thorax
  [6, 3, 0.01],   // handL - head
  [9, 0, 0.01],   // handR - pelvis
  [9, 2, 0.01],   // handR - thorax
  [9, 3, 0.01],   // handR - head
  [5, 0, 0.01],   // elbowL - pelvis
  [8, 0, 0.01],   // elbowR - pelvis
  [10, 2, 0.02],  // kneeL - thorax
  [12, 2, 0.02],  // kneeR - thorax
]);

/**
 * Create a 14-node 206-bone articulated contact body in hull/world coordinates.
 */
export function createArticulatedBody(opts = {}) {
  const N = ARTICULATED_NODE_COUNT;
  const totalMassKg = opts.totalMassKg ?? (opts.sex === 'female' ? 62.5 : 76.0);
  const scale = opts.heightScale ?? (opts.sex === 'female' ? 0.94 : 1.0);
  const px = opts.x ?? 0, py = opts.y ?? 0, pz = opts.z ?? 0;
  const yaw = opts.yaw ?? 0;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);

  const pos = new Float32Array(N * 3);
  const prev = new Float32Array(N * 3);
  const vel = new Float32Array(N * 3);
  const masses = new Float32Array(N);
  const invMass = new Float32Array(N);
  const radii = new Float32Array(N);
  const contactN = new Float32Array(N * 3);
  const contactForce = new Float32Array(N);
  const inContact = new Uint8Array(N);

  const vx0 = opts.vx ?? 0, vy0 = opts.vy ?? 0, vz0 = opts.vz ?? 0;
  const tumbleX = opts.tumbleX ?? 0, tumbleZ = opts.tumbleZ ?? 0;
  const dt0 = opts.dt0 ?? (1 / 60);

  for (let i = 0; i < N; i++) {
    const spec = ARTICULATED_BODY_NODES[i];
    masses[i] = spec.massFrac * totalMassKg;
    invMass[i] = 1 / masses[i];
    radii[i] = spec.radius * scale;
    const lx = spec.rest[0] * scale;
    const ly = spec.rest[1] * scale;
    const lz = spec.rest[2] * scale;
    const wx = px + cy * lx + sy * lz;
    const wy = py + ly;
    const wz = pz - sy * lx + cy * lz;
    pos[i * 3] = wx;
    pos[i * 3 + 1] = wy;
    pos[i * 3 + 2] = wz;
    const hf = physClamp(ly / (1.5 * scale), 0.12, 1.25);
    const nvx = vx0 + (cy * tumbleX + sy * tumbleZ) * hf;
    const nvy = vy0 + (i <= 3 ? 0.25 : 0.10) * Math.min(1.4, Math.hypot(vx0, vz0) * 0.28);
    const nvz = vz0 + (-sy * tumbleX + cy * tumbleZ) * hf;
    vel[i * 3] = nvx;
    vel[i * 3 + 1] = nvy;
    vel[i * 3 + 2] = nvz;
    prev[i * 3] = wx - nvx * dt0;
    prev[i * 3 + 1] = wy - nvy * dt0;
    prev[i * 3 + 2] = wz - nvz * dt0;
  }

  return {
    nodeCount: N,
    totalMassKg,
    scale,
    pos,
    prev,
    vel,
    masses,
    invMass,
    radii,
    contactN,
    contactForce,
    inContact,
    impactHeatJ: 0,
    peakHeadImpactNs: 0,
    lastHeadImpactNs: 0,
    groundReactionN: 0,
    fingerCurlL: 0.35,
    fingerCurlR: 0.35,
    handFloorL: 0,
    handFloorR: 0,
    age: 0,
    quiet: 0,
    settled: false,
    restRoll: 0,
    restPitch: 0,
    anchorX: px,
    anchorY: py,
    anchorZ: pz,
    active: true,
    recoveryPhase: 0,
    standingTimer: 0,
  };
}

/**
 * Compute exact 206-bone mass-weighted center of mass (m), linear CoM velocity (m/s),
 * and orthonormal torso frame (left, up, forward) directly from the 14 articulated nodes.
 */
export function computeArticulatedBodyFrame(body) {
  const p = body.pos, v = body.vel, m = body.masses;
  let cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0, mSum = 0;
  for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
    const mi = m[i], o = i * 3;
    cx += p[o] * mi; cy += p[o + 1] * mi; cz += p[o + 2] * mi;
    vx += v[o] * mi; vy += v[o + 1] * mi; vz += v[o + 2] * mi;
    mSum += mi;
  }
  const invM = 1 / (mSum || 1);
  cx *= invM; cy *= invM; cz *= invM;
  vx *= invM; vy *= invM; vz *= invM;

  // Torso longitudinal up = unit(thorax - pelvis)
  let ux = p[6] - p[0], uy = p[7] - p[1], uz = p[8] - p[2];
  let uLen = Math.hypot(ux, uy, uz);
  if (uLen < 1e-5) { ux = 0; uy = 1; uz = 0; uLen = 1; }
  ux /= uLen; uy /= uLen; uz /= uLen;

  // Torso pectoral left = unit(shoulderL - shoulderR) orthogonalized against up
  let lx = p[12] - p[21], ly = p[13] - p[22], lz = p[14] - p[23];
  const lDotU = lx * ux + ly * uy + lz * uz;
  lx -= ux * lDotU; ly -= uy * lDotU; lz -= uz * lDotU;
  let lLen = Math.hypot(lx, ly, lz);
  if (lLen < 1e-5) {
    // Fallback perpendicular to up
    const refX = Math.abs(uy) < 0.9 ? 0 : 1, refY = Math.abs(uy) < 0.9 ? 1 : 0, refZ = 0;
    lx = uy * refZ - uz * refY;
    ly = uz * refX - ux * refZ;
    lz = ux * refY - uy * refX;
    lLen = Math.hypot(lx, ly, lz) || 1;
  }
  lx /= lLen; ly /= lLen; lz /= lLen;

  // Torso chest-forward = left x up (matches +X left, +Y up, +Z forward)
  let fx = ly * uz - lz * uy;
  let fy = lz * ux - lx * uz;
  let fz = lx * uy - ly * ux;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen; fy /= fLen; fz /= fLen;

  return {
    com: [cx, cy, cz],
    comVel: [vx, vy, vz],
    up: [ux, uy, uz],
    left: [lx, ly, lz],
    forward: [fx, fy, fz],
  };
}

/**
 * Mass-weighted XPBD distance & range constraint projection + anatomical joint-limit solver
 * (prevents backward knee hyperextension, backward elbow hyperextension, spine folding, and
 * ribcage chirality inversion across all 14 clusters / 206 bones).
 */
export function projectArticulatedConstraints(body, iterations = 4) {
  const pos = body.pos;
  const invM = body.invMass;
  const sc = body.scale ?? 1;

  for (let it = 0; it < iterations; it++) {
    // 1. Mass-weighted XPBD bone & structural range links
    for (let c = 0; c < ARTICULATED_BODY_LINKS.length; c++) {
      const link = ARTICULATED_BODY_LINKS[c];
      const iA = link[0], iB = link[1];
      const minL = link[2] * sc, maxL = link[3] * sc, stiff = link[4];
      const a3 = iA * 3, b3 = iB * 3;
      const dx = pos[b3] - pos[a3];
      const dy = pos[b3 + 1] - pos[a3 + 1];
      const dz = pos[b3 + 2] - pos[a3 + 2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 1e-6) continue;
      let target = dist;
      if (dist < minL) target = minL;
      else if (dist > maxL) target = maxL;
      else continue;
      const wA = invM[iA], wB = invM[iB], wSum = wA + wB;
      if (wSum <= 0) continue;
      const corr = ((dist - target) / dist) * stiff / wSum;
      pos[a3]     += dx * corr * wA;
      pos[a3 + 1] += dy * corr * wA;
      pos[a3 + 2] += dz * corr * wA;
      pos[b3]     -= dx * corr * wB;
      pos[b3 + 1] -= dy * corr * wB;
      pos[b3 + 2] -= dz * corr * wB;
    }

    // 2. Strictly momentum-conserving (sum m_i * dx_i === 0) anatomical joint limits
    const frame = computeArticulatedBodyFrame(body);
    const [ux, uy, uz] = frame.up;
    const [lx, ly, lz] = frame.left;
    const [fx, fy, fz] = frame.forward;

    // 2a. Keep lumbar aligned along spine arc (prevent > 42 deg mid-spine snap; zero net momentum)
    const midX = 0.5 * (pos[0] + pos[6]), midY = 0.5 * (pos[1] + pos[7]), midZ = 0.5 * (pos[2] + pos[8]);
    const lumOffX = pos[3] - midX, lumOffY = pos[4] - midY, lumOffZ = pos[5] - midZ;
    const lumOffD = Math.hypot(lumOffX, lumOffY, lumOffZ);
    const maxLumOff = 0.085 * sc;
    if (lumOffD > maxLumOff) {
      const ex = (lumOffD - maxLumOff) / lumOffD * 0.55;
      const wL = invM[1], wP = invM[0], wT = invM[2];
      const denom = wL + 0.25 * wP + 0.25 * wT;
      const lam = ex / denom;
      pos[3] -= lumOffX * lam * wL;        pos[4] -= lumOffY * lam * wL;        pos[5] -= lumOffZ * lam * wL;
      pos[0] += lumOffX * lam * 0.5 * wP;  pos[1] += lumOffY * lam * 0.5 * wP;  pos[2] += lumOffZ * lam * 0.5 * wP;
      pos[6] += lumOffX * lam * 0.5 * wT;  pos[7] += lumOffY * lam * 0.5 * wT;  pos[8] += lumOffZ * lam * 0.5 * wT;
    }

    // 2b. Head/neck physiological cone limit (<= 55 deg from thoracic axis; zero net momentum)
    const hx = pos[9] - pos[6], hy = pos[10] - pos[7], hz = pos[11] - pos[8];
    const hLen = Math.hypot(hx, hy, hz) || 0.28 * sc;
    const hDotU = (hx * ux + hy * uy + hz * uz) / hLen;
    if (hDotU < 0.57) { // cos(55 deg) ~ 0.5736
      const need = (0.57 - hDotU) * hLen * 0.45;
      const wH = invM[3], wT = invM[2], wSum = wH + wT;
      const lam = need / wSum;
      pos[9]  += ux * lam * wH; pos[10] += uy * lam * wH; pos[11] += uz * lam * wH;
      pos[6]  -= ux * lam * wT; pos[7]  -= uy * lam * wT; pos[8]  -= uz * lam * wT;
    }

    // 2c. Pectoral girdle shoulder alignment (keep shoulders lateral to thorax; zero net momentum)
    for (let s = 0; s < 2; s++) {
      const sIdx = s === 0 ? 4 : 7;
      const sideSign = s === 0 ? 1 : -1;
      const so = sIdx * 3;
      const rx = pos[so] - pos[6], ry = pos[so + 1] - pos[7], rz = pos[so + 2] - pos[8];
      const lat = rx * lx + ry * ly + rz * lz;
      const wantLat = sideSign * 0.175 * sc;
      if (sideSign * lat < 0.13 * sc) {
        const push = (wantLat - lat) * 0.40;
        const wS = invM[sIdx], wT = invM[2], wSum = wS + wT;
        const lam = push / wSum;
        pos[so]     += lx * lam * wS; pos[so + 1] += ly * lam * wS; pos[so + 2] += lz * lam * wS;
        pos[6]      -= lx * lam * wT; pos[7]      -= ly * lam * wT; pos[8]      -= lz * lam * wT;
      }
    }

    // 2d. Strict Knee 1-DOF Posterior Hinge Limit (knees ONLY bend backward; exact zero net momentum)
    for (let s = 0; s < 2; s++) {
      const sideSign = s === 0 ? 1 : -1;
      const kIdx = s === 0 ? 10 : 12;
      const fIdx = s === 0 ? 11 : 13;
      const ko = kIdx * 3, fo = fIdx * 3;
      const hipX = pos[0] + lx * (sideSign * 0.095 * sc);
      const hipY = pos[1] + ly * (sideSign * 0.095 * sc);
      const hipZ = pos[2] + lz * (sideSign * 0.095 * sc);
      const chX = pos[fo] - hipX, chY = pos[fo + 1] - hipY, chZ = pos[fo + 2] - hipZ;
      const chLen = Math.hypot(chX, chY, chZ) || 1e-5;
      const kRelX = pos[ko] - hipX, kRelY = pos[ko + 1] - hipY, kRelZ = pos[ko + 2] - hipZ;
      const proj = (kRelX * chX + kRelY * chY + kRelZ * chZ) / (chLen * chLen);
      const perpX = kRelX - chX * proj, perpY = kRelY - chY * proj, perpZ = kRelZ - chZ * proj;
      const bendFwd = perpX * fx + perpY * fy + perpZ * fz;
      if (bendFwd < -0.015 * sc) {
        const fix = (-0.015 * sc - bendFwd) * 0.65;
        const wK = invM[kIdx], wP = invM[0], wF = invM[fIdx];
        const lam = fix / (wK + 0.25 * wP + 0.25 * wF);
        pos[ko]     += fx * lam * wK;        pos[ko + 1] += fy * lam * wK;        pos[ko + 2] += fz * lam * wK;
        pos[0]      -= fx * lam * 0.5 * wP;  pos[1]      -= fy * lam * 0.5 * wP;  pos[2]      -= fz * lam * 0.5 * wP;
        pos[fo]     -= fx * lam * 0.5 * wF;  pos[fo + 1] -= fy * lam * 0.5 * wF;  pos[fo + 2] -= fz * lam * 0.5 * wF;
      }
      const kLat = (pos[ko] - pos[0]) * lx + (pos[ko + 1] - pos[1]) * ly + (pos[ko + 2] - pos[2]) * lz;
      if (sideSign * kLat < -0.05 * sc) {
        const push = (sideSign * 0.02 * sc - kLat) * 0.45;
        const wK = invM[kIdx], wP = invM[0], lam = push / (wK + wP);
        pos[ko] += lx * lam * wK; pos[ko + 1] += ly * lam * wK; pos[ko + 2] += lz * lam * wK;
        pos[0]  -= lx * lam * wP; pos[1]      -= ly * lam * wP; pos[2]      -= lz * lam * wP;
      }
    }

    // 2e. Strict Elbow 1-DOF Anterior Hinge Limit (exact zero net momentum)
    for (let s = 0; s < 2; s++) {
      const sideSign = s === 0 ? 1 : -1;
      const sIdx = s === 0 ? 4 : 7;
      const eIdx = s === 0 ? 5 : 8;
      const hIdx = s === 0 ? 6 : 9;
      const so = sIdx * 3, eo = eIdx * 3, ho = hIdx * 3;
      const chX = pos[ho] - pos[so], chY = pos[ho + 1] - pos[so + 1], chZ = pos[ho + 2] - pos[so + 2];
      const chLen = Math.hypot(chX, chY, chZ) || 1e-5;
      const eRelX = pos[eo] - pos[so], eRelY = pos[eo + 1] - pos[so + 1], eRelZ = pos[eo + 2] - pos[so + 2];
      const proj = (eRelX * chX + eRelY * chY + eRelZ * chZ) / (chLen * chLen);
      const perpX = eRelX - chX * proj, perpY = eRelY - chY * proj, perpZ = eRelZ - chZ * proj;
      let bx = -fx * 0.85 + lx * (sideSign * 0.48) - ux * 0.20;
      let by = -fy * 0.85 + ly * (sideSign * 0.48) - uy * 0.20;
      let bz = -fz * 0.85 + lz * (sideSign * 0.48) - uz * 0.20;
      const bLen = Math.hypot(bx, by, bz) || 1;
      bx /= bLen; by /= bLen; bz /= bLen;
      const apexDot = perpX * bx + perpY * by + perpZ * bz;
      if (apexDot < -0.025 * sc) {
        const fix = (-0.025 * sc - apexDot) * 0.65;
        const wE = invM[eIdx], wS = invM[sIdx], wH = invM[hIdx];
        const lam = fix / (wE + 0.25 * wS + 0.25 * wH);
        pos[eo]     += bx * lam * wE;        pos[eo + 1] += by * lam * wE;        pos[eo + 2] += bz * lam * wE;
        pos[so]     -= bx * lam * 0.5 * wS;  pos[so + 1] -= by * lam * 0.5 * wS;  pos[so + 2] -= bz * lam * 0.5 * wS;
        pos[ho]     -= bx * lam * 0.5 * wH;  pos[ho + 1] -= by * lam * 0.5 * wH;  pos[ho + 2] -= bz * lam * 0.5 * wH;
      }
    }

    // 3. Self-collision separation between non-adjacent body clusters
    for (let p = 0; p < ARTICULATED_SELF_PAIRS.length; p++) {
      const [iA, iB, margin] = ARTICULATED_SELF_PAIRS[p];
      const a3 = iA * 3, b3 = iB * 3;
      const minD = body.radii[iA] + body.radii[iB] + margin * sc;
      const dx = pos[b3] - pos[a3], dy = pos[b3 + 1] - pos[a3 + 1], dz = pos[b3 + 2] - pos[a3 + 2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 1e-6 && dist < minD) {
        const wA = invM[iA], wB = invM[iB], wSum = wA + wB;
        const push = ((minD - dist) / dist) * 0.65 / wSum;
        pos[a3]     -= dx * push * wA;
        pos[a3 + 1] -= dy * push * wA;
        pos[a3 + 2] -= dz * push * wA;
        pos[b3]     += dx * push * wB;
        pos[b3 + 1] += dy * push * wB;
        pos[b3 + 2] += dz * push * wB;
      }
    }
  }
}

/**
 * Exact SI world-surface & obstacle contact impulse solver with Coulomb friction cone (|Ft| <= mu Fn)
 * and First Law kinetic-to-thermal impact dissipation tracking (`body.impactHeatJ`).
 *
 * `sampleWorld(x, y, z, prevY, radius)` returns `{ floorY, nx, ny, nz, wallPushX, wallPushZ, mu }`.
 */
export function resolveArticulatedWorldContacts(body, sampleWorld, dt, restitution = 0.08) {
  const pos = body.pos, prev = body.prev, vel = body.vel;
  const invDt = 1 / Math.max(1e-4, dt);
  body.lastHeadImpactNs = 0;
  let totalNormalN = 0;

  for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
    const o = i * 3;
    const r = body.radii[i];
    const x = pos[o], y = pos[o + 1], z = pos[o + 2];
    const s = sampleWorld(x, y, z, prev[o + 1], r, i);
    const nx = s.nx ?? 0, ny = s.ny ?? 1, nz = s.nz ?? 0;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const ux = nx / nLen, uy = ny / nLen, uz = nz / nLen;
    const mu = s.mu ?? DECK_FRICTION_DRY;

    let hit = false;
    // Lateral wall/bulwark/obstacle push-out with inelastic rebound + friction
    if (s.wallPushX || s.wallPushZ) {
      const wx = s.wallPushX ?? 0, wz = s.wallPushZ ?? 0;
      const wLen = Math.hypot(wx, wz);
      if (wLen > 1e-6) {
        pos[o] += wx;
        pos[o + 2] += wz;
        const wnx = wx / wLen, wnz = wz / wLen;
        const vx = (pos[o] - prev[o]) * invDt;
        const vz = (pos[o + 2] - prev[o + 2]) * invDt;
        const vn = vx * wnx + vz * wnz;
        if (vn < 0) {
          const jn = -(1 + restitution) * vn * body.masses[i];
          const dvx = (jn / body.masses[i]) * wnx;
          const dvz = (jn / body.masses[i]) * wnz;
          const keLoss = 0.5 * body.masses[i] * (1 - restitution * restitution) * vn * vn;
          body.impactHeatJ += keLoss;
          // Tangential Coulomb friction along wall
          const vtX = vx - vn * wnx, vtZ = vz - vn * wnz;
          const vtMag = Math.hypot(vtX, vtZ);
          const maxDvT = mu * Math.abs((1 + restitution) * vn);
          const fScale = vtMag > 1e-6 ? Math.min(1, maxDvT / vtMag) : 0;
          const nVx = vx + dvx - vtX * fScale;
          const nVz = vz + dvz - vtZ * fScale;
          prev[o] = pos[o] - nVx * dt;
          prev[o + 2] = pos[o + 2] - nVz * dt;
          if (i === ARTICULATED_NODE.HEAD) {
            body.lastHeadImpactNs += jn;
            if (jn > body.peakHeadImpactNs) body.peakHeadImpactNs = jn;
          }
          totalNormalN += jn * invDt;
          hit = true;
        }
      }
    }

    const minY = (s.floorY ?? 0) + r;
    const pen = minY - pos[o + 1];
    if (pen > 0) {
      // Pre-contact velocity from Verlet displacement
      const vx = (pos[o] - prev[o]) * invDt;
      const vy = (pos[o + 1] - prev[o + 1]) * invDt;
      const vz = (pos[o + 2] - prev[o + 2]) * invDt;
      pos[o]     += ux * pen * (ux === 0 ? 0 : 1);
      pos[o + 1] += uy * pen;
      pos[o + 2] += uz * pen * (uz === 0 ? 0 : 1);
      if (pos[o + 1] < minY) pos[o + 1] = minY;

      const vn = vx * ux + vy * uy + vz * uz;
      let jn = 0;
      let nVx = vx, nVy = vy, nVz = vz;
      if (vn < 0) {
        const effRest = Math.abs(vn) < 0.45 ? 0 : restitution;
        const dvN = -(1 + effRest) * vn;
        jn = dvN * body.masses[i];
        if (vn < -0.15) {
          body.impactHeatJ += 0.5 * body.masses[i] * (1 - effRest * effRest) * vn * vn;
        }
        nVx += ux * dvN;
        nVy += uy * dvN;
        nVz += uz * dvN;
      }
      // Static/dynamic resting normal support force >= weight component + impact impulse/dt
      const fnSupport = Math.max(jn * invDt, body.masses[i] * WORLD_GRAVITY_MPS2 * uy);
      // Tangential velocity along surface plane -> Coulomb friction cone |Ft| <= mu * Fn
      const vtn = nVx * ux + nVy * uy + nVz * uz;
      const vtx = nVx - vtn * ux, vty = nVy - vtn * uy, vtz = nVz - vtn * uz;
      const vtMag = Math.hypot(vtx, vty, vtz);
      if (vtMag > 1e-6) {
        const maxDvT = (mu * fnSupport / body.masses[i]) * dt;
        const fricFrac = Math.min(1, maxDvT / vtMag);
        nVx -= vtx * fricFrac;
        nVy -= vty * fricFrac;
        nVz -= vtz * fricFrac;
      }
      prev[o]     = pos[o] - nVx * dt;
      prev[o + 1] = pos[o + 1] - nVy * dt;
      prev[o + 2] = pos[o + 2] - nVz * dt;
      vel[o] = nVx; vel[o + 1] = nVy; vel[o + 2] = nVz;

      body.inContact[i] = 1;
      body.contactN[o] = ux; body.contactN[o + 1] = uy; body.contactN[o + 2] = uz;
      body.contactForce[i] = fnSupport;
      totalNormalN += fnSupport;
      if (i === ARTICULATED_NODE.HEAD && jn > 0) {
        body.lastHeadImpactNs += jn;
        if (jn > body.peakHeadImpactNs) body.peakHeadImpactNs = jn;
      }
    } else if (!hit) {
      body.inContact[i] = 0;
      body.contactForce[i] = 0;
      body.contactN[o] = 0; body.contactN[o + 1] = 1; body.contactN[o + 2] = 0;
      vel[o]     = (pos[o] - prev[o]) * invDt;
      vel[o + 1] = (pos[o + 1] - prev[o + 1]) * invDt;
      vel[o + 2] = (pos[o + 2] - prev[o + 2]) * invDt;
    }
  }
  body.groundReactionN = totalNormalN;
  return totalNormalN;
}

/**
 * Exact SI momentum-conserving collision between two articulated bodies (e.g., a cannon-blasted
 * sailor slamming into a shipmate on deck). Uses `resolveRigidImpact3D` on torso/pelvis clusters.
 */
export function resolveArticulatedBodyPairImpact(bodyA, bodyB, dt, restitution = 0.15) {
  let maxImpulseNs = 0;
  const pairs = [
    [ARTICULATED_NODE.PELVIS, ARTICULATED_NODE.PELVIS],
    [ARTICULATED_NODE.THORAX, ARTICULATED_NODE.THORAX],
    [ARTICULATED_NODE.THORAX, ARTICULATED_NODE.PELVIS],
    [ARTICULATED_NODE.PELVIS, ARTICULATED_NODE.THORAX],
  ];
  for (let p = 0; p < pairs.length; p++) {
    const [iA, iB] = pairs[p];
    const a3 = iA * 3, b3 = iB * 3;
    const dx = bodyB.pos[b3] - bodyA.pos[a3];
    const dy = bodyB.pos[b3 + 1] - bodyA.pos[a3 + 1];
    const dz = bodyB.pos[b3 + 2] - bodyA.pos[a3 + 2];
    const dist = Math.hypot(dx, dy, dz);
    const minD = bodyA.radii[iA] + bodyB.radii[iB];
    if (dist > 1e-6 && dist < minD) {
      const nx = dx / dist, ny = dy / dist, nz = dz / dist;
      const pen = minD - dist;
      const wA = bodyA.invMass[iA], wB = bodyB.invMass[iB], wSum = wA + wB;
      bodyA.pos[a3]     -= nx * pen * (wA / wSum);
      bodyA.pos[a3 + 1] -= ny * pen * (wA / wSum);
      bodyA.pos[a3 + 2] -= nz * pen * (wA / wSum);
      bodyB.pos[b3]     += nx * pen * (wB / wSum);
      bodyB.pos[b3 + 1] += ny * pen * (wB / wSum);
      bodyB.pos[b3 + 2] += nz * pen * (wB / wSum);

      const stateA = {
        x: bodyA.pos[a3], y: bodyA.pos[a3 + 1], z: bodyA.pos[a3 + 2],
        vx: bodyA.vel[a3], vy: bodyA.vel[a3 + 1], vz: bodyA.vel[a3 + 2],
        massKg: bodyA.masses[iA], restitution,
      };
      const stateB = {
        x: bodyB.pos[b3], y: bodyB.pos[b3 + 1], z: bodyB.pos[b3 + 2],
        vx: bodyB.vel[b3], vy: bodyB.vel[b3 + 1], vz: bodyB.vel[b3 + 2],
        massKg: bodyB.masses[iB], restitution,
      };
      const res = resolveRigidImpact3D(stateA, stateB, [nx, ny, nz]);
      if (res.impulseNs > 0) {
        bodyA.vel[a3] = stateA.vx; bodyA.vel[a3 + 1] = stateA.vy; bodyA.vel[a3 + 2] = stateA.vz;
        bodyB.vel[b3] = stateB.vx; bodyB.vel[b3 + 1] = stateB.vy; bodyB.vel[b3 + 2] = stateB.vz;
        bodyA.prev[a3] = bodyA.pos[a3] - stateA.vx * dt;
        bodyA.prev[a3 + 1] = bodyA.pos[a3 + 1] - stateA.vy * dt;
        bodyA.prev[a3 + 2] = bodyA.pos[a3 + 2] - stateA.vz * dt;
        bodyB.prev[b3] = bodyB.pos[b3] - stateB.vx * dt;
        bodyB.prev[b3 + 1] = bodyB.pos[b3 + 1] - stateB.vy * dt;
        bodyB.prev[b3 + 2] = bodyB.pos[b3 + 2] - stateB.vz * dt;
        bodyA.impactHeatJ += res.heatDepositedJ * 0.5;
        bodyB.impactHeatJ += res.heatDepositedJ * 0.5;
        if (res.impulseNs > maxImpulseNs) maxImpulseNs = res.impulseNs;
      }
    }
  }
  return maxImpulseNs;
}

/**
 * Newton's 3rd Law Contact-Reaction & Internal-Muscle Actuator for 14-node 206-bone articulated
 * bodies.
 *
 * Strictly enforces conservation of linear momentum:
 *   - Every internal limb/spine/roll muscle force applies `+F` to node B and `-F` to node A
 *     (zero net impulse when airborne — NO magic sky-hooks or mid-air levitation!).
 *   - Upward & lateral torso/pelvis push-off forces are ONLY generated when limbs (`handL/R`,
 *     `elbowL/R`, `kneeL/R`, `footL/R`) are in physical deck/ground contact (`inContact[i] == 1`),
 *     pairing `+F_lift` on the upper body with `-F_lift` pressing the contacting limb down into
 *     the deck/ground, bounded by real human muscle force limits and deck Coulomb friction!
 *
 * `act` (Float32Array[24]):
 *   0: axialRollTorque (-1..1, rolls supine body left/right onto side & prone via hip/shoulder couple)
 *   1: spineArchFlex   (-1..1, curls chin/chest forward or extends back)
 *   2: torsoLiftDrive  ( 0..1, arm/shoulder push-up drive against contacting palms/elbows)
 *   3: hipStandDrive   ( 0..1, leg squat extension drive against contacting knees/feet)
 *   4..7:   armL [reachFwd, reachLat, reachDown, pushForce]
 *   8..11:  armR [reachFwd, reachLat, reachDown, pushForce]
 *   12..15: legL [tuckFwd,  stanceLat, plantDown, legDrive]
 *   16..19: legR [tuckFwd,  stanceLat, plantDown, legDrive]
 *   20..21: head [chinTuck, horizonLift]
 *   22..23: hand [openPalmL, openPalmR]
 */
export function applyArticulatedMotorActuator(body, act, gEff, dt, strength = 1.0) {
  if (!act || strength <= 1e-4) return { netAirForceMag: 0, pushForceN: 0 };
  const pos = body.pos, prev = body.prev, vel = body.vel, invM = body.invMass;
  const sc = body.scale ?? 1;
  const frame = computeArticulatedBodyFrame(body);
  const [ux, uy, uz] = frame.up;
  const [lx, ly, lz] = frame.left;
  const [fx, fy, fz] = frame.forward;

  // World-up unit vector opposite to felt effective gravity
  let wux = -(gEff?.[0] ?? 0), wuy = -(gEff?.[1] ?? -WORLD_GRAVITY_MPS2), wuz = -(gEff?.[2] ?? 0);
  const wuLen = Math.hypot(wux, wuy, wuz) || WORLD_GRAVITY_MPS2;
  wux /= wuLen; wuy /= wuLen; wuz /= wuLen;

  // Horizontal forward/left directions projected onto deck plane (perpendicular to world-up)
  const makeHoriz = (vx, vy, vz, fbX, fbY, fbZ) => {
    const d = vx * wux + vy * wuy + vz * wuz;
    let hx = vx - wux * d, hy = vy - wuy * d, hz = vz - wuz * d;
    let l = Math.hypot(hx, hy, hz);
    if (l < 1e-4) {
      const df = fbX * wux + fbY * wuy + fbZ * wuz;
      hx = fbX - wux * df; hy = fbY - wuy * df; hz = fbZ - wuz * df;
      l = Math.hypot(hx, hy, hz) || 1;
    }
    return [hx / l, hy / l, hz / l];
  };
  const [hfx, hfy, hfz] = makeHoriz(fx, fy, fz, ux, uy, uz);
  const [hlx, hly, hlz] = [
    wuy * hfz - wuz * hfy,
    wuz * hfx - wux * hfz,
    wux * hfy - wuy * hfx,
  ];

  // Helper: apply an exact Newton's 3rd Law equal-and-opposite force pair (+F on B, -F on A)
  const dt2 = dt * dt;
  const applyPairForce = (iA, iB, fX, fY, fZ) => {
    const a3 = iA * 3, b3 = iB * 3;
    const imA = invM[iA], imB = invM[iB];
    pos[b3]     += fX * imB * dt2;
    pos[b3 + 1] += fY * imB * dt2;
    pos[b3 + 2] += fZ * imB * dt2;
    pos[a3]     -= fX * imA * dt2;
    pos[a3 + 1] -= fY * imA * dt2;
    pos[a3 + 2] -= fZ * imA * dt2;
  };

  // Helper: internal PD servo pulling node iB toward relative target offset from node iA
  const servoPair = (iA, iB, tx, ty, tz, kp, kd, maxN) => {
    const a3 = iA * 3, b3 = iB * 3;
    const ex = (pos[a3] + tx) - pos[b3];
    const ey = (pos[a3 + 1] + ty) - pos[b3 + 1];
    const ez = (pos[a3 + 2] + tz) - pos[b3 + 2];
    const dvx = vel[a3] - vel[b3];
    const dvy = vel[a3 + 1] - vel[b3 + 1];
    const dvz = vel[a3 + 2] - vel[b3 + 2];
    let fX = (ex * kp + dvx * kd) * strength;
    let fY = (ey * kp + dvy * kd) * strength;
    let fZ = (ez * kp + dvz * kd) * strength;
    const mag = Math.hypot(fX, fY, fZ);
    const lim = maxN * strength;
    if (mag > lim && mag > 1e-6) {
      const s = lim / mag;
      fX *= s; fY *= s; fZ *= s;
    }
    applyPairForce(iA, iB, fX, fY, fZ);
  };

  // 1. Axial Roll Couple (rolls supine body onto side -> prone/quadruped using real shoulder/pelvis torque!)
  const rollCmd = physClamp(act[0], -1, 1);
  if (Math.abs(rollCmd) > 0.01) {
    const fRoll = rollCmd * 260 * strength;
    // Couple across left/right shoulders along chest-forward axis (equal & opposite -> zero net linear force!)
    applyPairForce(ARTICULATED_NODE.SHOULDER_R, ARTICULATED_NODE.SHOULDER_L, fx * fRoll, fy * fRoll, fz * fRoll);
    // Counter-assist at knees to initiate hip turn
    applyPairForce(ARTICULATED_NODE.KNEE_R, ARTICULATED_NODE.KNEE_L, fx * fRoll * 0.55, fy * fRoll * 0.55, fz * fRoll * 0.55);
  }

  // 2. Spinal Erector / Glute Hip-Extension & Core Flexion (strictly zero-net-momentum internal pairs!)
  // Anatomically calibrated: a human lying flat on their back (supine, fwdUp > 0.45) cannot Dracula-pop
  // straight vertical — they MUST roll off their back via axialRollTorque & elbow/palm push first!
  const fwdUp = fx * wux + fy * wuy + fz * wuz;
  const supineFactor = physClamp((fwdUp - 0.30) / 0.45, 0, 1);
  const spineCmd = physClamp(act[1], -1, 1);
  if (Math.abs(spineCmd) > 0.01) {
    if (spineCmd > 0) {
      // Erector spinae + glutes extend torso upright once rolled off supine back
      const maxExt = (210 * (1 - 0.68 * supineFactor)) * spineCmd;
      const extTgtX = wux * (0.45 * sc);
      const extTgtY = wuy * (0.45 * sc);
      const extTgtZ = wuz * (0.45 * sc);
      servoPair(ARTICULATED_NODE.PELVIS, ARTICULATED_NODE.THORAX, extTgtX, extTgtY, extTgtZ, 260 * spineCmd * (1 - 0.6 * supineFactor), 36 * spineCmd, maxExt);
      servoPair(ARTICULATED_NODE.PELVIS, ARTICULATED_NODE.LUMBAR, extTgtX * 0.5, extTgtY * 0.5, extTgtZ * 0.5, 160 * spineCmd * (1 - 0.6 * supineFactor), 24 * spineCmd, maxExt * 0.65);
    } else {
      const fCurl = (-spineCmd) * 180 * strength;
      applyPairForce(ARTICULATED_NODE.PELVIS, ARTICULATED_NODE.THORAX, fx * fCurl, fy * fCurl, fz * fCurl);
    }
  }
  const chinTuck = physClamp(act[20], -1, 1);
  const headLift = physClamp(act[21], -1, 1);
  const headAct = Math.max(Math.abs(chinTuck), Math.abs(headLift));
  if (headAct > 0.02) {
    const headTgtX = (ux * 0.26 + fx * (0.12 * chinTuck) + wux * (0.14 * headLift)) * sc;
    const headTgtY = (uy * 0.26 + fy * (0.12 * chinTuck) + wuy * (0.14 * headLift)) * sc;
    const headTgtZ = (uz * 0.26 + fz * (0.12 * chinTuck) + wuz * (0.14 * headLift)) * sc;
    servoPair(ARTICULATED_NODE.THORAX, ARTICULATED_NODE.HEAD, headTgtX, headTgtY, headTgtZ, 180 * headAct, 22 * headAct, 160 * headAct);
  }

  // 3. Bilateral Arms: Protective Fall-Arrest Reach, Palm Plant & Contact-Coupled Push-Up!
  const torsoLiftDrive = physClamp(act[2], 0, 1);
  let totalPushN = 0;
  for (let s = 0; s < 2; s++) {
    const base = s === 0 ? 4 : 8;
    const sideSign = s === 0 ? 1 : -1;
    const sIdx = s === 0 ? ARTICULATED_NODE.SHOULDER_L : ARTICULATED_NODE.SHOULDER_R;
    const eIdx = s === 0 ? ARTICULATED_NODE.ELBOW_L : ARTICULATED_NODE.ELBOW_R;
    const hIdx = s === 0 ? ARTICULATED_NODE.HAND_L : ARTICULATED_NODE.HAND_R;

    const rFwd = physClamp(act[base], -1, 1);
    const rLat = physClamp(act[base + 1], -1, 1);
    const rDn  = physClamp(act[base + 2], -1, 1);
    const armPush = physClamp(act[base + 3], 0, 1);
    const armAct = physClamp(Math.max(armPush, Math.abs(rFwd), Math.abs(rLat), Math.abs(rDn)), 0, 1);

    if (armAct > 0.02) {
      // Target hand position relative to shoulder in world-up/horizontal frame
      const hTx = (hfx * (0.32 * rFwd) + hlx * (sideSign * (0.16 + 0.26 * rLat)) - wux * (0.44 * rDn)) * sc;
      const hTy = (hfy * (0.32 * rFwd) + hly * (sideSign * (0.16 + 0.26 * rLat)) - wuy * (0.44 * rDn)) * sc;
      const hTz = (hfz * (0.32 * rFwd) + hlz * (sideSign * (0.16 + 0.26 * rLat)) - wuz * (0.44 * rDn)) * sc;
      servoPair(sIdx, hIdx, hTx, hTy, hTz, 230 * armAct, 28 * armAct, 220 * armAct);

      // Keep elbow cleanly flared outward/posteriorly so arm push-up never collapses inward
      const eTx = (hTx * 0.45 - fx * 0.14 * sc + lx * (sideSign * 0.10 * sc));
      const eTy = (hTy * 0.45 - fy * 0.14 * sc + ly * (sideSign * 0.10 * sc));
      const eTz = (hTz * 0.45 - fz * 0.14 * sc + lz * (sideSign * 0.10 * sc));
      servoPair(sIdx, eIdx, eTx, eTy, eTz, 140 * armAct, 18 * armAct, 120 * armAct);
    }

    // STRICT NEWTON'S 3RD LAW PUSH-UP: arm pushes thorax/shoulder UP ONLY if hand or elbow is touching surface!
    const contactNode = body.inContact[hIdx] ? hIdx : (body.inContact[eIdx] ? eIdx : -1);
    if (contactNode >= 0 && (torsoLiftDrive > 0.02 || armPush > 0.02)) {
      const pushN = (torsoLiftDrive * 0.65 + armPush * 0.35) * 310 * strength;
      const cn3 = contactNode * 3;
      const cnx = body.contactN[cn3], cny = body.contactN[cn3 + 1], cnz = body.contactN[cn3 + 2];
      applyPairForce(contactNode, ARTICULATED_NODE.THORAX, cnx * pushN * 0.65, cny * pushN * 0.65, cnz * pushN * 0.65);
      applyPairForce(contactNode, sIdx, cnx * pushN * 0.35, cny * pushN * 0.35, cnz * pushN * 0.35);
      totalPushN += pushN;
    }

    // Palm flatness & open-finger reflex when hand is pressing into deck
    const openPalm = physClamp(act[22 + s], 0, 1);
    const onFloor = body.inContact[hIdx] ? 1 : 0;
    if (s === 0) {
      body.handFloorL = onFloor * physClamp(0.4 + 0.6 * openPalm, 0, 1);
      body.fingerCurlL = onFloor ? (0.04 + 0.14 * (1 - openPalm)) : (0.12 + 0.45 * (1 - openPalm));
    } else {
      body.handFloorR = onFloor * physClamp(0.4 + 0.6 * openPalm, 0, 1);
      body.fingerCurlR = onFloor ? (0.04 + 0.14 * (1 - openPalm)) : (0.12 + 0.45 * (1 - openPalm));
    }
  }

  // 4. Bilateral Legs: Knee-Tuck, Split-Stance Foot Plant & Contact-Coupled Squat Drive!
  const hipStandDrive = physClamp(act[3], 0, 1);
  for (let s = 0; s < 2; s++) {
    const base = s === 0 ? 12 : 16;
    const sideSign = s === 0 ? 1 : -1;
    const kIdx = s === 0 ? ARTICULATED_NODE.KNEE_L : ARTICULATED_NODE.KNEE_R;
    const fIdx = s === 0 ? ARTICULATED_NODE.FOOT_L : ARTICULATED_NODE.FOOT_R;

    const tuckFwd   = physClamp(act[base], -1, 1);
    const stanceLat = physClamp(act[base + 1], -1, 1);
    const plantDn   = physClamp(act[base + 2], -1, 1);
    const legDrive  = physClamp(act[base + 3], 0, 1);
    const legAct = physClamp(Math.max(legDrive, hipStandDrive, Math.abs(tuckFwd), Math.abs(plantDn)), 0, 1);

    if (legAct > 0.02) {
      // Knee target relative to pelvis (tuck forward under chest during kneel / split-stance!)
      const kTx = (hfx * (0.30 * tuckFwd) + hlx * (sideSign * (0.13 + 0.15 * stanceLat)) - wux * (0.28 + 0.16 * plantDn)) * sc;
      const kTy = (hfy * (0.30 * tuckFwd) + hly * (sideSign * (0.13 + 0.15 * stanceLat)) - wuy * (0.28 + 0.16 * plantDn)) * sc;
      const kTz = (hfz * (0.30 * tuckFwd) + hlz * (sideSign * (0.13 + 0.15 * stanceLat)) - wuz * (0.28 + 0.16 * plantDn)) * sc;
      servoPair(ARTICULATED_NODE.PELVIS, kIdx, kTx, kTy, kTz, 330 * legAct, 40 * legAct, 360 * legAct);

      // Foot target relative to pelvis (swing flat under hips/forward for athletic stand-up!)
      const fTx = (hfx * (0.24 * tuckFwd) + hlx * (sideSign * (0.14 + 0.16 * stanceLat)) - wux * (0.62 + 0.24 * plantDn)) * sc;
      const fTy = (hfy * (0.24 * tuckFwd) + hly * (sideSign * (0.14 + 0.16 * stanceLat)) - wuy * (0.62 + 0.24 * plantDn)) * sc;
      const fTz = (hfz * (0.24 * tuckFwd) + hlz * (sideSign * (0.14 + 0.16 * stanceLat)) - wuz * (0.62 + 0.24 * plantDn)) * sc;
      servoPair(ARTICULATED_NODE.PELVIS, fIdx, fTx, fTy, fTz, 380 * legAct, 45 * legAct, 440 * legAct);
    }

    // STRICT NEWTON'S 3RD LAW LEG STAND-UP DRIVE:
    // Pelvis & thorax rise ONLY when foot (full squat drive) or knee (kneel push) is contacting deck!
    // Attenuated when lying flat supine (you cannot squat vertically off your shoulder blades!).
    const legLeverage = 1.0 - 0.82 * supineFactor;
    if (body.inContact[fIdx] && (hipStandDrive > 0.02 || legDrive > 0.02)) {
      const fo = fIdx * 3;
      const pelvAboveFoot = (pos[0] - pos[fo]) * wux + (pos[1] - pos[fo + 1]) * wuy + (pos[2] - pos[fo + 2]) * wuz;
      const heightErr = physClamp((0.85 * sc - pelvAboveFoot) / (0.35 * sc), 0, 1);
      const pelvVelUp = vel[0] * wux + vel[1] * wuy + vel[2] * wuz;
      const driveFrac = physClamp((hipStandDrive * 0.65 + legDrive * 0.35) * (0.42 + 0.58 * heightErr) - pelvVelUp * 0.28, 0, 1.0);
      const driveN = driveFrac * 680 * legLeverage * strength;
      const fn3 = fIdx * 3;
      const cnx = body.contactN[fn3], cny = body.contactN[fn3 + 1], cnz = body.contactN[fn3 + 2];
      // Steer pelvis horizontally over planted foot (real CoM balance over support base!)
      const toFootX = (pos[fo] - pos[0]), toFootZ = (pos[fo + 2] - pos[2]);
      const steerX = physClamp(toFootX * 240, -160, 160) * legLeverage * strength;
      const steerZ = physClamp(toFootZ * 240, -160, 160) * legLeverage * strength;
      applyPairForce(fIdx, ARTICULATED_NODE.PELVIS, cnx * driveN * 0.68 + steerX, cny * driveN * 0.68, cnz * driveN * 0.68 + steerZ);
      applyPairForce(fIdx, ARTICULATED_NODE.THORAX, cnx * driveN * 0.32 + steerX * 0.4, cny * driveN * 0.32, cnz * driveN * 0.32 + steerZ * 0.4);
      totalPushN += driveN;
    } else if (body.inContact[kIdx] && (hipStandDrive > 0.02 || legDrive > 0.02)) {
      const driveN = (hipStandDrive * 0.55 + legDrive * 0.45) * 340 * legLeverage * strength;
      const kn3 = kIdx * 3;
      const cnx = body.contactN[kn3], cny = body.contactN[kn3 + 1], cnz = body.contactN[kn3 + 2];
      applyPairForce(kIdx, ARTICULATED_NODE.PELVIS, cnx * driveN * 0.72, cny * driveN * 0.72, cnz * driveN * 0.72);
      applyPairForce(kIdx, ARTICULATED_NODE.LUMBAR, cnx * driveN * 0.28, cny * driveN * 0.28, cnz * driveN * 0.28);
      totalPushN += driveN;
    }
  }

  return { netAirForceMag: 0, pushForceN: totalPushN };
}

/**
 * Step a 14-node 206-bone articulated body one physics step (with substeps):
 * Verlet integration under exact non-inertial `gEff`, Newton's 3rd Law neural actuator forces,
 * mass-weighted XPBD bone/joint-limit projection, and Coulomb world contact resolution.
 */
export function stepArticulatedBody3D(body, gEff, sampleWorld, dt, opts = {}) {
  const substeps = opts.substeps ?? 4;
  const h = Math.max(1e-4, dt) / substeps;
  const h2 = h * h;
  const damp = opts.damping ?? 0.992;
  const restitution = opts.restitution ?? 0.08;
  const motorAct = opts.motorAct ?? null;
  const motorStrength = opts.motorStrength ?? 0;
  const pos = body.pos, prev = body.prev, vel = body.vel;

  let peakPushN = 0;
  for (let sub = 0; sub < substeps; sub++) {
    // 1. Verlet ballistic integration under exact non-inertial felt gravity `gEff`
    for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
      const o = i * 3;
      const x = pos[o], y = pos[o + 1], z = pos[o + 2];
      const vx = (x - prev[o]) * damp;
      const vy = (y - prev[o + 1]) * damp;
      const vz = (z - prev[o + 2]) * damp;
      prev[o] = x; prev[o + 1] = y; prev[o + 2] = z;
      pos[o]     = x + vx + gEff[0] * h2;
      pos[o + 1] = y + vy + gEff[1] * h2;
      pos[o + 2] = z + vz + gEff[2] * h2;
      vel[o]     = (pos[o] - x) / h;
      vel[o + 1] = (pos[o + 1] - y) / h;
      vel[o + 2] = (pos[o + 2] - z) / h;
    }

    // 2. Newton's 3rd Law muscle & contact-reaction actuator
    if (motorAct && motorStrength > 1e-4) {
      const res = applyArticulatedMotorActuator(body, motorAct, gEff, h, motorStrength);
      if (res.pushForceN > peakPushN) peakPushN = res.pushForceN;
    }

    // 3. Mass-weighted XPBD bone lengths, anatomical knee/elbow/spine/neck limits, and self-collisions
    projectArticulatedConstraints(body, opts.constraintIters ?? 4);

    // 4. World deck/bulwark/obstacle/terrain contact with Coulomb friction + First Law heat
    resolveArticulatedWorldContacts(body, sampleWorld, h, restitution);
  }
  body.age += dt;
  return { peakPushN, groundReactionN: body.groundReactionN, headImpactNs: body.lastHeadImpactNs };
}
