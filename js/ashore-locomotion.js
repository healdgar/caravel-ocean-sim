// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Physical GTA V/VI-grade on-land character locomotion controller (100% pure simulation, FPS-ready).
// Drives weighted momentum, 3-gait speeds (stroll / walk / athletic sprint), cornering bank, uphill/downhill
// slope adaptation, ballistic jumping with coyote time & input buffering, multi-angle wall sliding, and
// spring-damped landing compression for GPU skeletal pose solving (js/wgsl/crew-solve.js).

export const ASHORE_STROLL_MS = 1.45;
export const ASHORE_WALK_MS = 2.40;
export const ASHORE_RUN_MS = 6.00;
export const ASHORE_GRAVITY_MS2 = 12.8;
export const ASHORE_JUMP_VY_MS = 5.45;
export const ASHORE_JUMP_FWD_BOOST_MS = 0.75;
export const ASHORE_COYOTE_S = 0.12;
export const ASHORE_JUMP_BUFFER_S = 0.13;
export const ASHORE_STEP_SNAP_DOWN_M = 0.36;
export const ASHORE_WALK_STRIDE_M = 1.30;
export const ASHORE_RUN_STRIDE_M = 2.38;
export const ASHORE_WALK_CLIP_S = 4 / 3;
export const ASHORE_RUN_CLIP_S = 0.80;

const ashoreClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const ashoreWrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export function createAshoreLocomotion(x = 0, y = 0, z = 0, yaw = 0) {
  return {
    x, y, z,
    vx: 0, vy: 0, vz: 0,
    yaw,
    turnRate: 0,
    groundY: y,
    grounded: true,
    coyoteTimer: ASHORE_COYOTE_S,
    jumpBuffer: 0,
    airborneTime: 0,
    takeoffPulse: 0,
    landSquash: 0,
    landSquashVel: 0,
    impactSpeed: 0,
    recoverTimer: 0,
    jumpFoot: 1,
    speed: 0,
    runBlend: 0,
    walkWeight: 0,
    walkTime: 0,
    runTime: 0,
    stridePhase: 0,
    leanForward: 0,
    bankRoll: 0,
    slopePitch: 0,
    slopeRoll: 0,
    stopWeight: 0,
    gazeYaw: 0,
    gazePitch: 0,
    headBobPhase: 0,
    headBobAmp: 0,
    camFovAdd: 0,
    camLagDist: 0,
    camLandDip: 0,
    _jumpWasDown: false,
  };
}

export function resetAshoreLocomotion(st, x, y, z, yaw = 0) {
  const gy = Number.isFinite(y) ? y : 0;
  st.x = x; st.y = gy; st.z = z;
  st.vx = 0; st.vy = 0; st.vz = 0;
  st.yaw = yaw; st.turnRate = 0;
  st.groundY = gy; st.grounded = true;
  st.coyoteTimer = ASHORE_COYOTE_S; st.jumpBuffer = 0;
  st.airborneTime = 0; st.takeoffPulse = 0;
  st.landSquash = 0; st.landSquashVel = 0; st.impactSpeed = 0; st.recoverTimer = 0;
  st.jumpFoot = 1; st.speed = 0; st.runBlend = 0; st.walkWeight = 0;
  st.leanForward = 0; st.bankRoll = 0; st.slopePitch = 0; st.slopeRoll = 0; st.stopWeight = 0;
  st.gazeYaw = 0; st.gazePitch = 0;
  st.headBobPhase = 0; st.headBobAmp = 0;
  st.camFovAdd = 0; st.camLagDist = 0; st.camLandDip = 0;
  st._jumpWasDown = false;
  return st;
}

function ashoreSlideStep(x, z, dx, dz, open, footY = NaN) {
  if (!open) return { x: x + dx, z: z + dz, blocked: false, movedX: dx, movedZ: dz };
  if (open(x + dx, z + dz, footY)) return { x: x + dx, z: z + dz, blocked: false, movedX: dx, movedZ: dz };
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-6) return { x, z, blocked: true, movedX: 0, movedZ: 0 };
  const ux = dx / dist, uz = dz / dist;
  // Try progressive tangent slide angles (±30°, ±55°, ±75°) and axis projections so running along angled
  // Lisbon masonry walls, fences, boulders, curbs, and quays glides smoothly without snagging.
  const candidates = [];
  for (const deg of [30, -30, 55, -55, 75, -75]) {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    const sx = ux * c - uz * s, sz = ux * s + uz * c;
    const proj = Math.max(0.15, c) * dist;
    candidates.push([sx * proj, sz * proj, proj]);
  }
  if (Math.abs(dx) > 1e-5) candidates.push([dx, 0, Math.abs(dx)]);
  if (Math.abs(dz) > 1e-5) candidates.push([0, dz, Math.abs(dz)]);
  candidates.sort((a, b) => b[2] - a[2]);
  for (const [cx, cz] of candidates) {
    if (open(x + cx, z + cz, footY)) return { x: x + cx, z: z + cz, blocked: true, movedX: cx, movedZ: cz };
  }
  return { x, z, blocked: true, movedX: 0, movedZ: 0 };
}

/**
 * Advances physical on-land character movement, jumping, slope adaptation, and GPU animation telemetry.
 */
export function stepAshoreLocomotion(st, rawDt, input = {}, world = {}) {
  const dt = ashoreClamp(Number.isFinite(rawDt) ? rawDt : 1 / 60, 0, 0.06);
  const ground = typeof world.ground === 'function' ? world.ground : () => st.groundY;
  const open = typeof world.open === 'function' ? world.open : null;
  const walkClipS = Number.isFinite(world.walkClipDuration) && world.walkClipDuration > 0 ? world.walkClipDuration : ASHORE_WALK_CLIP_S;
  const runClipS = Number.isFinite(world.runClipDuration) && world.runClipDuration > 0 ? world.runClipDuration : ASHORE_RUN_CLIP_S;

  const fwd = ashoreClamp(Number(input.fwd) || 0, -1, 1);
  const str = ashoreClamp(Number(input.str) || 0, -1, 1);
  const sprint = Boolean(input.sprint);
  const stroll = Boolean(input.stroll) && !sprint;
  const camYaw = Number.isFinite(input.camYaw) ? input.camYaw : 0;
  const camPitch = Number.isFinite(input.camPitch) ? input.camPitch : 0;
  const firstPerson = Boolean(input.firstPerson);
  const jumpHeld = Boolean(input.jumpHeld);
  const jumpEdge = Boolean(input.jumpPressed) || (jumpHeld && !st._jumpWasDown);
  st._jumpWasDown = jumpHeld;

  if (jumpEdge) st.jumpBuffer = ASHORE_JUMP_BUFFER_S;
  else st.jumpBuffer = Math.max(0, st.jumpBuffer - dt);

  if (st.grounded) st.coyoteTimer = ASHORE_COYOTE_S;
  else st.coyoteTimer = Math.max(0, st.coyoteTimer - dt);

  if (st.recoverTimer > 0) st.recoverTimer = Math.max(0, st.recoverTimer - dt);

  // Desired horizontal world velocity from camera-relative WASD input.
  // Camera looks along (sin(camYaw), -cos(camYaw)); right is (cos(camYaw), sin(camYaw)).
  const cy = Math.cos(camYaw), sy = Math.sin(camYaw);
  const rawX = fwd * sy + str * cy;
  const rawZ = -fwd * cy + str * sy;
  const rawMag = Math.hypot(rawX, rawZ);
  const hasInput = rawMag > 1e-4;
  const dirX = hasInput ? rawX / rawMag : 0;
  const dirZ = hasInput ? rawZ / rawMag : 0;
  const inputScale = Math.min(1, rawMag);

  // Subtle uphill slowdown & heavy-landing recovery slowdown (authentic GTA physical weight).
  const slopeMod = st.grounded ? ashoreClamp(1 - Math.max(0, st.slopePitch) * 0.42 + Math.max(0, -st.slopePitch) * 0.08, 0.72, 1.06) : 1;
  const recoverMod = st.recoverTimer > 0 ? ashoreClamp(1 - st.recoverTimer * 1.4, 0.48, 1) : 1;
  const maxSpeed = (sprint ? ASHORE_RUN_MS : stroll ? ASHORE_STROLL_MS : ASHORE_WALK_MS) * inputScale * slopeMod * recoverMod;
  const targetVx = dirX * maxSpeed;
  const targetVz = dirZ * maxSpeed;

  const prevVx = st.vx, prevVz = st.vz;
  const prevSpeed = Math.hypot(prevVx, prevVz);

  // Weighted acceleration, braking, counter-pivot, and reduced mid-air control.
  let accel;
  if (!st.grounded) {
    accel = hasInput ? 3.4 : 0.8;
  } else if (!hasInput) {
    accel = 17.5;
  } else {
    const align = prevSpeed > 0.35 ? (prevVx * dirX + prevVz * dirZ) / prevSpeed : 1;
    if (align < -0.25) accel = 22.0; // sharp GTA pivot plant & reversal
    else accel = sprint ? 11.5 : 14.5;
  }
  const dvx = targetVx - st.vx, dvz = targetVz - st.vz;
  const dvLen = Math.hypot(dvx, dvz);
  const maxDv = accel * dt;
  if (dvLen <= maxDv || dvLen < 1e-6) {
    st.vx = targetVx;
    st.vz = targetVz;
  } else {
    const f = maxDv / dvLen;
    st.vx += dvx * f;
    st.vz += dvz * f;
  }

  // Trigger jump if buffered and within grounded/coyote window.
  let jumpedThisStep = false;
  if (st.jumpBuffer > 0 && st.coyoteTimer > 0) {
    st.vy = ASHORE_JUMP_VY_MS;
    st.grounded = false;
    st.coyoteTimer = 0;
    st.jumpBuffer = 0;
    st.airborneTime = 0;
    st.takeoffPulse = 1.0;
    // Alternate lead leg cleanly from the current gait phase so running jumps launch off the natural planted foot.
    st.jumpFoot = Math.sin(st.stridePhase) >= 0 ? 1 : -1;
    const hSpd = Math.hypot(st.vx, st.vz);
    if (hSpd > 0.8) {
      const boost = Math.min(ASHORE_JUMP_FWD_BOOST_MS, hSpd * 0.16);
      st.vx += (st.vx / hSpd) * boost;
      st.vz += (st.vz / hSpd) * boost;
    }
    jumpedThisStep = true;
  }

  // Variable jump arc: releasing Space while rising trims vertical velocity slightly for crisp control over low walls/steps.
  if (!st.grounded && !jumpHeld && st.vy > 2.2) {
    st.vy -= ASHORE_GRAVITY_MS2 * 0.55 * dt;
  }

  // Horizontal displacement with multi-angle smooth wall/fence/boulder sliding (passes footY for jump vaulting).
  const stepDx = st.vx * dt;
  const stepDz = st.vz * dt;
  if (Math.abs(stepDx) > 1e-7 || Math.abs(stepDz) > 1e-7) {
    const slid = ashoreSlideStep(st.x, st.z, stepDx, stepDz, open, st.y);
    st.x = slid.x;
    st.z = slid.z;
    if (slid.blocked && dt > 1e-5) {
      // Bleed blocked normal component smoothly without killing tangent slide speed.
      st.vx = slid.movedX / dt;
      st.vz = slid.movedZ / dt;
    }
  }

  // Vertical terrain, rock-top, & ballistic gravity integration.
  const sampledG = ground(st.x, st.z, st.y);
  const nextGroundY = Number.isFinite(sampledG) ? sampledG : st.groundY;
  st.groundY = nextGroundY;

  if (st.grounded && !jumpedThisStep) {
    const drop = st.y - nextGroundY;
    if (drop > ASHORE_STEP_SNAP_DOWN_M) {
      // Stepped or sprinted off a ledge/quay/embankment -> natural ballistic fall!
      st.grounded = false;
      st.airborneTime = 0;
      st.vy = Math.min(0, st.vy);
    } else {
      st.y = nextGroundY;
      st.vy = 0;
    }
  }

  if (!st.grounded) {
    st.airborneTime += dt;
    st.vy -= ASHORE_GRAVITY_MS2 * dt;
    st.y += st.vy * dt;
    if (st.y <= nextGroundY && st.vy <= 0) {
      const impact = Math.max(0, -st.vy);
      st.y = nextGroundY;
      st.vy = 0;
      st.grounded = true;
      st.impactSpeed = impact;
      // Critically damped spring impact compression scaled by fall velocity.
      const squashImpulse = ashoreClamp((impact - 1.0) / 5.4, 0.22, 1.0);
      st.landSquash = Math.min(1.0, Math.max(st.landSquash, squashImpulse * 0.62));
      st.landSquashVel = squashImpulse * 6.4;
      st.camLandDip = Math.min(0.26, squashImpulse * 0.22);
      if (impact > 6.6) {
        st.recoverTimer = Math.min(0.32, (impact - 6.0) * 0.06);
      }
      st.airborneTime = 0;
    }
  }

  // Spring-damper decay on landing squash & takeoff pulse.
  if (st.grounded) {
    const k = 95, damp = 18.5;
    const acc = -k * st.landSquash - damp * st.landSquashVel;
    st.landSquashVel += acc * dt;
    st.landSquash = ashoreClamp(st.landSquash + st.landSquashVel * dt, 0, 1);
    if (st.landSquash < 0.002 && Math.abs(st.landSquashVel) < 0.01) {
      st.landSquash = 0;
      st.landSquashVel = 0;
    }
  } else {
    st.landSquash *= Math.exp(-dt * 12);
    st.landSquashVel = 0;
  }
  st.takeoffPulse *= Math.exp(-dt * 9.5);
  st.camLandDip *= Math.exp(-dt * 10.5);

  // Horizontal speed, heading turn inertia, and cornering bank rate.
  const speed = Math.hypot(st.vx, st.vz);
  st.speed = speed;
  const prevYaw = st.yaw;
  const lookYaw = Math.atan2(sy, -cy);
  const moving = speed > 0.16;
  const goalYaw = firstPerson
    ? lookYaw
    : (moving ? Math.atan2(st.vx, st.vz) : (hasInput ? Math.atan2(dirX, dirZ) : st.yaw));
  const yawDiff = ashoreWrapAngle(goalYaw - st.yaw);
  const turnSpeed = firstPerson ? 18.0 : (moving ? (sprint ? 8.2 : 10.8) : 6.0);
  const maxTurn = turnSpeed * dt;
  st.yaw = ashoreWrapAngle(st.yaw + ashoreClamp(yawDiff, -maxTurn, maxTurn));
  const instTurnRate = dt > 1e-5 ? ashoreWrapAngle(st.yaw - prevYaw) / dt : 0;
  st.turnRate += (instTurnRate - st.turnRate) * (1 - Math.exp(-dt * 10));

  // Sample terrain slope along character heading (+Z local) and actor-left (+X local).
  // Clamp sheer pier/curb/quay drop-offs (>0.55 m over 0.45 m) back to standing groundY so standing near
  // a waterfront edge keeps boots and posture level instead of tilting toward the drop-off.
  const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw);
  const lx = Math.cos(st.yaw), lz = -Math.sin(st.yaw);
  const probe = 0.45;
  const safeSlopeH = (px, pz) => {
    const h = ground(px, pz, st.y);
    return (Number.isFinite(h) && Math.abs(h - nextGroundY) <= 0.55) ? h : nextGroundY;
  };
  const hFwd = safeSlopeH(st.x + fx * probe, st.z + fz * probe);
  const hBack = safeSlopeH(st.x - fx * probe, st.z - fz * probe);
  const hPlusX = safeSlopeH(st.x + lx * probe, st.z + lz * probe);
  const hMinusX = safeSlopeH(st.x - lx * probe, st.z - lz * probe);
  const rawPitch = Math.atan2(hFwd - hBack, probe * 2);
  const rawRoll = Math.atan2(hPlusX - hMinusX, probe * 2);
  const slopeLerp = 1 - Math.exp(-dt * 10);
  st.slopePitch += (ashoreClamp(rawPitch, -0.52, 0.52) - st.slopePitch) * slopeLerp;
  st.slopeRoll += (ashoreClamp(rawRoll, -0.42, 0.42) - st.slopeRoll) * slopeLerp;

  // Smooth continuous Idle -> Walk -> Jog -> Sprint blend weights & phase-locked gait clocks (zero foot sliding).
  const targetWalkW = st.grounded ? ashoreClamp(speed / 0.85, 0, 1) : 0.25;
  const targetRunBlend = ashoreClamp((speed - 2.65) / (ASHORE_RUN_MS - 2.9), 0, 1);
  st.walkWeight += (targetWalkW - st.walkWeight) * (1 - Math.exp(-dt * 12));
  st.runBlend += (targetRunBlend - st.runBlend) * (1 - Math.exp(-dt * 9.5));

  if (st.grounded && speed > 0.04) {
    // Phase-lock Walk and Run clips to the same cyclic stride phase so crossfading Walk <-> Run NEVER scissor-steps!
    const effStride = ASHORE_WALK_STRIDE_M + (ASHORE_RUN_STRIDE_M - ASHORE_WALK_STRIDE_M) * st.runBlend;
    const dCycle = (speed * dt) / effStride;
    st.stridePhase = (st.stridePhase + dCycle * Math.PI * 2) % (Math.PI * 2);
    const normPhase = st.stridePhase / (Math.PI * 2);
    st.walkTime = normPhase * walkClipS;
    st.runTime = normPhase * runClipS;
    st.headBobPhase = (st.headBobPhase + dCycle * Math.PI * 2) % (Math.PI * 2);
  }

  // Physical forward/back acceleration lean + sprint drive + braking counter-lean + uphill climb lean.
  const accelWorldX = dt > 1e-5 ? (st.vx - prevVx) / dt : 0;
  const accelWorldZ = dt > 1e-5 ? (st.vz - prevVz) / dt : 0;
  const accelForward = accelWorldX * fx + accelWorldZ * fz;
  const braking = st.grounded && !hasInput && speed > 0.65 ? ashoreClamp(speed / ASHORE_RUN_MS, 0, 1) : 0;
  st.stopWeight += (braking - st.stopWeight) * (1 - Math.exp(-dt * 11));

  const targetLean = st.grounded
    ? ashoreClamp(
        st.runBlend * 0.16
        + ashoreClamp(accelForward * 0.022, -0.18, 0.20)
        + st.slopePitch * 0.35
        - st.stopWeight * 0.14,
        -0.22,
        0.34,
      )
    : ashoreClamp(0.10 - ashoreClamp(st.vy / 8.0, -0.22, 0.20), -0.06, 0.28);
  st.leanForward += (targetLean - st.leanForward) * (1 - Math.exp(-dt * 9.5));

  // GTA V/VI centrifugal cornering bank into turns (scales with turnRate * speed).
  const targetBank = st.grounded
    ? ashoreClamp(st.turnRate * Math.min(speed, ASHORE_RUN_MS) * 0.028, -0.24, 0.24)
    : ashoreClamp(st.turnRate * 0.04, -0.14, 0.14);
  st.bankRoll += (targetBank - st.bankRoll) * (1 - Math.exp(-dt * 9.0));

  // Camera-aligned head gaze relative to character body facing.
  const relLookYaw = ashoreWrapAngle(lookYaw - st.yaw);
  const targetGazeYaw = ashoreClamp(relLookYaw * 0.68, -0.82, 0.82);
  const targetGazePitch = ashoreClamp(camPitch * 0.65, -0.45, 0.42);
  const gazeK = 1 - Math.exp(-dt * 10);
  st.gazeYaw += (targetGazeYaw - st.gazeYaw) * gazeK;
  st.gazePitch += (targetGazePitch - st.gazePitch) * gazeK;

  // Camera dynamic feedback (subtle GTA sprint FOV kick + spring pullback + rhythmic FPS head bob).
  const targetFovAdd = st.runBlend * 6.5 * (Math.PI / 180) + (st.grounded ? 0 : 1.8 * (Math.PI / 180));
  const targetLag = st.runBlend * 0.58 + (st.grounded ? 0 : 0.25);
  const targetBobAmp = st.grounded ? (0.016 * st.walkWeight + 0.032 * st.runBlend) : 0;
  st.camFovAdd += (targetFovAdd - st.camFovAdd) * (1 - Math.exp(-dt * 6.5));
  st.camLagDist += (targetLag - st.camLagDist) * (1 - Math.exp(-dt * 6.0));
  st.headBobAmp += (targetBobAmp - st.headBobAmp) * (1 - Math.exp(-dt * 10));

  const airborneBlend = st.grounded ? 0 : Math.min(1, 0.35 + st.airborneTime * 8.0);
  const airVelNorm = ashoreClamp(st.vy / ASHORE_JUMP_VY_MS, -1, 1);

  return {
    active: true,
    gaitSpeed: speed,
    runBlend: st.runBlend,
    walkWeight: st.walkWeight,
    walkTime: st.walkTime,
    runTime: st.runTime,
    leanForward: st.leanForward,
    bankRoll: st.bankRoll,
    airborne: airborneBlend,
    airVelNorm,
    takeoffPulse: st.takeoffPulse,
    landSquash: st.landSquash,
    jumpFoot: st.jumpFoot,
    slopePitch: st.slopePitch,
    slopeRoll: st.slopeRoll,
    stopWeight: st.stopWeight,
    stridePhase: st.stridePhase,
    gazeYaw: st.gazeYaw,
    gazePitch: st.gazePitch,
  };
}
