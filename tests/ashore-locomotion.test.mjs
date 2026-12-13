// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ASHORE_COYOTE_S,
  ASHORE_JUMP_BUFFER_S,
  ASHORE_RUN_CLIP_S,
  ASHORE_RUN_MS,
  ASHORE_STROLL_MS,
  ASHORE_WALK_CLIP_S,
  ASHORE_WALK_MS,
  createAshoreLocomotion,
  resetAshoreLocomotion,
  stepAshoreLocomotion,
} from '../js/ashore-locomotion.js';
import { createMateFigure, stepMateFigure } from '../js/first-mate.js';

const flatGround = () => 2.0;

test('weighted 3-gait speeds: stroll, brisk walk, athletic sprint, and smooth braking', () => {
  const st = createAshoreLocomotion(0, 2, 0, 0);
  // Stroll (Alt + W)
  let lm;
  for (let i = 0; i < 60; i++) {
    lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, stroll: true, camYaw: 0 }, { ground: flatGround });
  }
  assert.ok(Math.abs(st.speed - ASHORE_STROLL_MS) < 0.08, `stroll speed ${st.speed}`);
  assert.ok(lm.runBlend < 0.01, 'stroll never triggers runBlend');

  // Brisk walk (W)
  for (let i = 0; i < 60; i++) {
    lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, camYaw: 0 }, { ground: flatGround });
  }
  assert.ok(Math.abs(st.speed - ASHORE_WALK_MS) < 0.08, `walk speed ${st.speed}`);
  assert.ok(lm.walkWeight > 0.95 && lm.runBlend < 0.05);

  // Athletic sprint (Shift + W): ramps smoothly with forward lean & sprint FOV kick
  const prevSpeed = st.speed;
  lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, camYaw: 0 }, { ground: flatGround });
  assert.ok(st.speed > prevSpeed && st.speed < ASHORE_RUN_MS, 'weighted acceleration, not instant teleport');
  for (let i = 0; i < 90; i++) {
    lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, camYaw: 0 }, { ground: flatGround });
  }
  assert.ok(Math.abs(st.speed - ASHORE_RUN_MS) < 0.12, `sprint speed ${st.speed}`);
  assert.ok(lm.runBlend > 0.92, `runBlend ${lm.runBlend}`);
  assert.ok(lm.leanForward > 0.10, `forward sprint lean ${lm.leanForward}`);
  assert.ok(st.camFovAdd > 0.08, `sprint FOV kick ${st.camFovAdd}`);

  // Release input: brakes smoothly to rest with counter-lean
  let peakStop = 0;
  for (let i = 0; i < 60; i++) {
    lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 0, camYaw: 0 }, { ground: flatGround });
    peakStop = Math.max(peakStop, lm.stopWeight);
  }
  assert.ok(peakStop > 0.25, `braking stopWeight ${peakStop}`);
  assert.ok(st.speed < 0.02, `settled speed ${st.speed}`);
});

test('physical ballistic jump, running broad-jump boost, landing compression squash, and recovery', () => {
  const st = createAshoreLocomotion(0, 2, 0, 0);
  for (let i = 0; i < 45; i++) {
    stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, camYaw: 0 }, { ground: flatGround });
  }
  const preJumpSpeed = st.speed;
  const lm0 = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, jumpPressed: true, jumpHeld: true, camYaw: 0 }, { ground: flatGround });
  assert.equal(st.grounded, false, 'left ground immediately on Space press');
  assert.ok(st.vy > 4.5, `initial jump vy ${st.vy}`);
  assert.ok(st.speed > preJumpSpeed + 0.2, 'running broad jump adds horizontal boost');
  assert.ok(lm0.airborne > 0.2 && lm0.airVelNorm > 0.7);

  let maxH = 0, landed = false, maxSquash = 0, sawFall = false;
  for (let i = 0; i < 120; i++) {
    const lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, jumpHeld: true, camYaw: 0 }, { ground: flatGround });
    maxH = Math.max(maxH, st.y - 2.0);
    if (!st.grounded && st.vy < -1.0) sawFall = true;
    if (st.grounded && !landed && i > 5) {
      landed = true;
      maxSquash = Math.max(maxSquash, lm.landSquash);
    } else if (landed) {
      maxSquash = Math.max(maxSquash, lm.landSquash);
    }
  }
  assert.ok(maxH > 0.95 && maxH < 1.40, `physical jump height ${maxH.toFixed(2)} m`);
  assert.equal(sawFall, true, 'passed through apex and ballistic descent');
  assert.equal(landed, true, 'returned cleanly to ground');
  assert.ok(maxSquash > 0.35, `landing compression squash ${maxSquash.toFixed(2)}`);
  assert.ok(st.landSquash < 0.05, `landing squash spring recovered to ${st.landSquash.toFixed(3)}`);
});

test('coyote time after ledge step-off and jump input buffering right before touchdown', () => {
  // High quay (+3 m) dropping off at z < -1 m to a lower wharf (+0.5 m)
  const quayGround = (_x, z) => (z > -1.0 ? 3.0 : 0.5);
  const st = createAshoreLocomotion(0, 3.0, -0.8, Math.PI);
  // Sprint forward (camYaw=0 -> moves along -Z) off the ledge!
  for (let i = 0; i < 12; i++) {
    stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, camYaw: 0 }, { ground: quayGround });
  }
  assert.equal(st.grounded, false, 'stepped off high quay into natural ballistic fall');
  assert.ok(st.coyoteTimer > 0 && st.coyoteTimer <= ASHORE_COYOTE_S, `coyote window active: ${st.coyoteTimer}`);
  // Press Space during coyote window -> launches upward cleanly!
  stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, jumpPressed: true, jumpHeld: true, camYaw: 0 }, { ground: quayGround });
  assert.ok(st.vy > 4.5, `coyote jump triggered upward velocity ${st.vy}`);

  // Jump buffering: queue Space right before touchdown and verify automatic re-jump on contact
  resetAshoreLocomotion(st, 0, 2.0, 0, 0);
  stepAshoreLocomotion(st, 1 / 60, { jumpPressed: true, jumpHeld: true }, { ground: flatGround });
  let queued = false, rejumped = false;
  for (let i = 0; i < 90; i++) {
    const nearLand = !st.grounded && st.vy < -3.0 && (st.y - 2.0) < 0.25 && !queued;
    if (nearLand) queued = true;
    stepAshoreLocomotion(st, 1 / 60, { jumpPressed: nearLand, jumpHeld: queued }, { ground: flatGround });
    if (queued && !st.grounded && st.vy > 4.0) { rejumped = true; break; }
  }
  assert.equal(queued, true, 'queued jump right before touchdown');
  assert.equal(rejumped, true, `jump input buffer (${ASHORE_JUMP_BUFFER_S}s) triggered immediate rebound`);
});

test('phase-locked Walk <-> Run gait continuity, GTA cornering bank, and angled wall sliding', () => {
  const st = createAshoreLocomotion(0, 2.0, 0, 0);
  let prevPhase = 0;
  for (let i = 0; i < 90; i++) {
    const sprint = i >= 30;
    const lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint, camYaw: 0 }, { ground: flatGround });
    // Verify walkTime / ASHORE_WALK_CLIP_S === runTime / ASHORE_RUN_CLIP_S at every single frame (zero scissor-stepping!)
    const wNorm = lm.walkTime / ASHORE_WALK_CLIP_S;
    const rNorm = lm.runTime / ASHORE_RUN_CLIP_S;
    assert.ok(Math.abs(wNorm - rNorm) < 1e-6, `phase lock drift ${Math.abs(wNorm - rNorm)}`);
    const dPhase = ((lm.stridePhase - prevPhase) + Math.PI * 2) % (Math.PI * 2);
    assert.ok(dPhase >= 0 && dPhase < 0.8, `smooth forward stride advance ${dPhase}`);
    prevPhase = lm.stridePhase;
  }

  // Turn sharply right while sprinting -> measurable centrifugal cornering bank
  let peakBank = 0;
  for (let i = 0; i < 20; i++) {
    const lm = stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, camYaw: i * 0.10 }, { ground: flatGround });
    peakBank = Math.max(peakBank, Math.abs(lm.bankRoll));
  }
  assert.ok(peakBank > 0.05, `cornering bankRoll ${peakBank}`);

  // Diagonal 45-deg Lisbon masonry wall: running into it glides cleanly along the wall rather than sticking
  const angledWall = (x, z) => (x + z) >= -0.05;
  resetAshoreLocomotion(st, 0, 2.0, 0, 0);
  for (let i = 0; i < 45; i++) {
    stepAshoreLocomotion(st, 1 / 60, { fwd: 1, sprint: true, camYaw: 0 }, { ground: flatGround, open: angledWall });
    assert.equal(angledWall(st.x, st.z), true, 'never penetrates angled masonry wall');
  }
  assert.ok(Math.hypot(st.x, st.z) > 1.2, `slid cleanly along angled wall (${st.x.toFixed(2)}, ${st.z.toFixed(2)})`);

  // Sheer waterfront pier/quay drop-off beside feet must NOT falsely tilt slopeRoll/slopePitch!
  const pierEdge = (x) => (x >= -0.15 ? 2.4 : 0.0);
  resetAshoreLocomotion(st, 0.0, 2.4, 0, 0);
  let edgeLm;
  for (let i = 0; i < 30; i++) {
    edgeLm = stepAshoreLocomotion(st, 1 / 60, { fwd: 0, camYaw: 0 }, { ground: pierEdge });
  }
  assert.ok(Math.abs(edgeLm.slopeRoll) < 0.01 && Math.abs(edgeLm.slopePitch) < 0.01, `pier edge stays level (${edgeLm.slopeRoll}, ${edgeLm.slopePitch})`);
});

test('stepMateFigure drives captain airborne height & landMotion and First Mate athletic sprint catch-up', () => {
  const mate = createMateFigure({ id: 9, name: 'Ines', sex: 'f', age: 27 });
  const loco = createAshoreLocomotion(10, 2.0, 10, 0);
  const open = () => true;

  // Sprint captain forward & jump -> captainFigure mirrors exact airborne Y and landMotion
  for (let i = 0; i < 25; i++) {
    const lm = stepAshoreLocomotion(loco, 1 / 60, { fwd: 1, sprint: true, jumpPressed: i === 20, jumpHeld: i >= 20, camYaw: 0 }, { ground: flatGround, open });
    stepMateFigure(mate, 1 / 60, {
      ashore: true,
      captain: { x: loco.x, y: loco.y, z: loco.z, yaw: loco.yaw, viewYaw: 0, landMotion: lm },
      ground: flatGround,
      open,
      firstPerson: false,
    });
  }
  assert.ok(mate.captainFigure.position[1] > 2.3, `captainFigure lifted airborne to y=${mate.captainFigure.position[1].toFixed(2)}`);
  assert.equal(mate.captainFigure.landMotion.active, true);
  assert.ok(mate.captainFigure.landMotion.airborne > 0.2);

  // Move captain far away so First Mate sprints athletically to catch up
  let matePeakRun = 0;
  for (let i = 0; i < 90; i++) {
    stepMateFigure(mate, 1 / 60, {
      ashore: true,
      captain: { x: loco.x + 14, y: 2.0, z: loco.z, yaw: 0, viewYaw: 0, landMotion: null },
      ground: flatGround,
      open,
      firstPerson: false,
    });
    matePeakRun = Math.max(matePeakRun, mate.figure.landMotion?.runBlend ?? 0);
  }
  assert.ok(matePeakRun > 0.7, `First Mate sprinted with runBlend=${matePeakRun.toFixed(2)}`);
});
