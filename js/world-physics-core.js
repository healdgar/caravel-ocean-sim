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
  const surgeAccel = physClamp(boat.surgeAcceleration ?? 0, -6, 6);

  const prevRollRate = prevRates?.rollRate ?? rollRate;
  const prevPitchRate = prevRates?.pitchRate ?? pitchRate;
  const prevHeaveVel = prevRates?.heaveVel ?? heaveVel;
  const prevLeewayVel = prevRates?.leewayVel ?? leewayVel;

  const rollAccel = physClamp((rollRate - prevRollRate) * invDt, -14, 14);
  const pitchAccel = physClamp((pitchRate - prevPitchRate) * invDt, -12, 12);
  const heaveAccel = physClamp((heaveVel - prevHeaveVel) * invDt, -9, 9);
  const swayAccel = physClamp((leewayVel - prevLeewayVel) * invDt, -6, 6);

  if (prevRates) {
    prevRates.rollRate = rollRate;
    prevRates.pitchRate = pitchRate;
    prevRates.heaveVel = heaveVel;
    prevRates.leewayVel = leewayVel;
  }

  const rx = posLocal?.[0] ?? 0;
  const ry = posLocal?.[1] ?? 1.5;
  const rz = posLocal?.[2] ?? 0;

  // Euler + centripetal + linear hull station acceleration in hull axes.
  const ax = -ry * rollAccel - rx * (rollRate * rollRate + yawRate * yawRate) + swayAccel;
  const ay = heaveAccel + rx * rollAccel - rz * pitchAccel;
  const az = ry * pitchAccel - rz * (pitchRate * pitchRate + yawRate * yawRate) - surgeAccel;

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
