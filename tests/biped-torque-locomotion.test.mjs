// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Physics, Newton-Euler conservation, gravity-collapse honesty, bilateral symmetry,
// 44-DOF dexterous hand tendon physics, carried-object payload wrenches, zero-clip
// standstill-to-walk/run/turn/wave locomotion, push-stumble, and WebGPU WGSL
// verification for Waterworld's 91-DOF Humanoid (47-DOF Body + 44-DOF Hands).

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BIPED_NUM_JOINTS,
  BIPED_NUM_BODIES,
  BIPED_TOTAL_DOF,
  BIPED_J,
  BIPED_JOINT_SPECS,
  BIPED_JOINT_MIRROR_IDX,
  BIPED_JOINT_MIRROR_SIGN,
  buildBipedTorqueModel,
  createBipedTorqueState,
  resetBipedTorqueState,
  stepBipedTorqueSubstep,
  stepBipedTorqueControl,
  updateBipedKinematics,
  computeBipedMomentum,
  setBipedPayload,
} from '../js/biped-torque-sim.js';
import {
  HAND_DOF_PER_SIDE,
  HAND_TOTAL_DOF,
  HAND_PRESET,
  createHandsTorqueState,
  stepHandsTorque,
  packHandSummary,
} from '../js/hand-torque-sim.js';
import {
  BIPED_OBS_DIM,
  BIPED_ACT_DIM,
  BIPED_OBS_MIRROR_IDX,
  BIPED_OBS_MIRROR_SIGN,
  BIPED_WEIGHT_FLOATS,
  bipedPelvisHeading,
  bipedSpinalCpgQ,
  bipedGaitFrequencyHz,
  evaluateBipedTorquePolicy,
} from '../js/biped-torque-policy.js';
import { HUMAN_BIPED_TORQUE_WEIGHTS } from '../js/models/human-biped-torque-weights.js';
import {
  BIPED_TORQUE_PAYLOAD_FLOATS,
  createBipedTorqueController,
  stepBipedTorqueController,
  getBipedHeadEyeWorld,
  packBipedTorquePosePayload,
} from '../js/biped-torque-controller.js';
import { CREW_SOLVE_OP, crewSolveWGSL } from '../js/wgsl/crew-solve.js';
import { WORLD_GRAVITY_MPS2 } from '../js/world-physics-core.js';

test('47-DOF Featherstone ABA (42 bodies, 41 joints) conserves linear & angular momentum in 0g and exact free-fall', () => {
  assert.equal(BIPED_TOTAL_DOF, 47);
  assert.equal(BIPED_NUM_BODIES, 42);
  assert.equal(BIPED_NUM_JOINTS, 41);
  const model = buildBipedTorqueModel({ sex: 'male' });
  assert.equal(Math.round(model.totalMass * 10) / 10, 76.0);
  const female = buildBipedTorqueModel({ sex: 'female' });
  assert.equal(Math.round(female.totalMass * 10) / 10, 62.5);

  const st = createBipedTorqueState(model, { x: 0, y: 10, z: 0, yaw: 0.3 });
  const com0 = [st.comWorld[0], st.comWorld[1], st.comWorld[2]];
  const mom0 = computeBipedMomentum(st);
  const targetQ = new Float32Array(BIPED_NUM_JOINTS);
  const zeroG = { dt: 0.001, gravity: [0, 0, 0], sampleSurface: () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.8 }) };

  for (let step = 0; step < 300; step++) {
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
      const sp = BIPED_JOINT_SPECS[j];
      const mid = 0.5 * (sp.min + sp.max), amp = 0.28 * (sp.max - sp.min);
      targetQ[j] = mid + amp * Math.sin(step * 0.02 + j * 1.1);
    }
    stepBipedTorqueSubstep(st, targetQ, zeroG);
  }
  updateBipedKinematics(st);
  const mom1 = computeBipedMomentum(st);
  const comDrift = Math.hypot(
    st.comWorld[0] - com0[0],
    st.comWorld[1] - com0[1],
    st.comWorld[2] - com0[2],
  );
  const linErr = Math.hypot(
    mom1.linear[0] - mom0.linear[0],
    mom1.linear[1] - mom0.linear[1],
    mom1.linear[2] - mom0.linear[2],
  );
  const angErr = Math.hypot(
    mom1.angular[0] - mom0.angular[0],
    mom1.angular[1] - mom0.angular[1],
    mom1.angular[2] - mom0.angular[2],
  );
  assert.ok(comDrift < 2.5e-3, `0g CoM drift should be ~millimeter scale, got ${comDrift}`);
  assert.ok(linErr < 0.85, `0g linear momentum error bounded by O(dt) Euler, got ${linErr}`);
  assert.ok(angErr < 0.35, `0g angular momentum error bounded by O(dt) Euler, got ${angErr}`);

  // Exact 0.5 s free-fall under g = 9.80665 m/s^2 matches kinematic -0.5*g*t^2 to < 4 mm
  resetBipedTorqueState(st, { x: 0, y: 10, z: 0, yaw: 0.3 });
  const cFall0 = st.comWorld[1];
  for (let s = 0; s < 500; s++) {
    stepBipedTorqueSubstep(st, null, { dt: 0.001, gravity: [0, -WORLD_GRAVITY_MPS2, 0], passive: true, sampleSurface: () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.8 }) });
  }
  updateBipedKinematics(st);
  const dyFall = st.comWorld[1] - cFall0;
  const exactFall = -0.5 * WORLD_GRAVITY_MPS2 * 0.5 * 0.5;
  assert.ok(Math.abs(dyFall - exactFall) < 0.004, `0.5s freefall dy=${dyFall.toFixed(5)} vs exact=${exactFall.toFixed(5)}`);
});

test('Zero-torque passive mode immediately collapses the standing 47-DOF skeleton onto the ground under gravity', () => {
  const ctrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  const y0 = ctrl.state.pos[1];
  const head0 = ctrl.state.headHeight;
  assert.ok(y0 > 0.90 && head0 > 1.55, `Expected standing pelvis>0.90 & head>1.55, got ${y0}/${head0}`);

  for (let k = 0; k < 90; k++) { // 1.5 s at 60 FPS with passive = true (tau = 0!)
    stepBipedTorqueController(ctrl, { cmdSpeed: 0, passive: true }, 1 / 60);
  }
  assert.equal(ctrl.state.fallen, true, 'Zero-torque passive biped MUST collapse under gravity');
  assert.ok(ctrl.state.pos[1] < 0.35, `Expected pelvis collapsed < 0.35 m, got ${ctrl.state.pos[1].toFixed(3)}`);
  assert.ok(ctrl.state.headHeight < 0.55, `Expected head collapsed < 0.55 m, got ${ctrl.state.headHeight.toFixed(3)}`);

  // Mid-sprint torque cutoff: ragdoll must tumble and settle cleanly on stone with ZERO contact/ROM launch!
  const sprintFall = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  for (let k = 0; k < 90; k++) stepBipedTorqueController(sprintFall, { cmdSpeed: 3.6, desiredHeading: 0 }, 1 / 60);
  let maxFallY = 0;
  for (let k = 0; k < 108; k++) { // 1.8 s passive ragdoll tumble & settle
    stepBipedTorqueController(sprintFall, { cmdSpeed: 0, passive: true }, 1 / 60);
    if (sprintFall.state.pos[1] > maxFallY) maxFallY = sprintFall.state.pos[1];
  }
  const restSpd = Math.hypot(sprintFall.state.comVelWorld[0], sprintFall.state.comVelWorld[1], sprintFall.state.comVelWorld[2]);
  assert.equal(sprintFall.state.fallen, true, 'Mid-sprint passive cutoff must collapse');
  assert.ok(maxFallY < 1.15, `Mid-sprint ragdoll must NEVER launch into air (maxY=${maxFallY.toFixed(3)} m)`);
  assert.ok(sprintFall.state.pos[1] > 0.03 && sprintFall.state.pos[1] < 0.35, `Expected clean ground rest (0.03..0.35 m), got ${sprintFall.state.pos[1].toFixed(3)} m`);
  assert.ok(restSpd < 0.35, `Collapsed ragdoll must settle smoothly to rest (speed=${restSpd.toFixed(3)} m/s)`);
});

test('Open-loop spinal CPG alone (without closed-loop neural balance policy) genuinely collapses under gravity', () => {
  const model = buildBipedTorqueModel({ sex: 'male' });
  const st = createBipedTorqueState(model);
  const qCpg = new Float32Array(BIPED_NUM_JOINTS);
  for (const spd of [0.0, 1.6, 3.8]) {
    bipedSpinalCpgQ(0, spd, qCpg);
    resetBipedTorqueState(st, { x: 0, z: 0, yaw: 0, qInit: qCpg, gaitPhase: 0 });
    for (let k = 0; k < 150; k++) { // 3.0 s open-loop without neural policy
      bipedSpinalCpgQ(st.gaitPhase, spd, qCpg);
      st.gaitPhase = (st.gaitPhase + bipedGaitFrequencyHz(spd) * 2 * Math.PI * 0.02) % (Math.PI * 2);
      stepBipedTorqueControl(st, qCpg, {}, 0.02);
    }
    assert.equal(st.fallen, true, `Open-loop CPG without neural balance must fall at spd=${spd}`);
  }
});

test('44-DOF modular dexterous hand tendon physics drives per-digit opposition, pointing, power grip, and open-palm bracing', () => {
  assert.equal(HAND_DOF_PER_SIDE, 22);
  assert.equal(HAND_TOTAL_DOF, 44);
  const hands = createHandsTorqueState();
  stepHandsTorque(hands, { speed: 0, presetL: HAND_PRESET.POINT, presetR: HAND_PRESET.POWER_GRIP }, 0.45);
  const sL = packHandSummary(hands.left, new Float32Array(8));
  const sR = packHandSummary(hands.right, new Float32Array(8));
  // Pointing left hand: straight index (< 0.15) while middle/ring/pinky curl (> 0.85)
  assert.ok(sL[2] < 0.15 && sL[3] > 0.85 && sL[5] > 0.90, `POINT index must extend while other digits curl: ${[...sL].map(v => v.toFixed(2))}`);
  // Power grip right hand: strong thumb opposition (> 0.75) + curled fingers (> 0.90) + cupped palmar arch (> 0.6)
  assert.ok(sR[0] > 0.75 && sR[2] > 0.90 && sR[7] > 0.60, `POWER_GRIP must oppose thumb & cup palm: ${[...sR].map(v => v.toFixed(2))}`);
  // Open-palm fall-arrest brace splays fingers wide and extends MCPs
  stepHandsTorque(hands, { speed: 0, fallen: true, passive: false }, 0.45);
  const sBrace = packHandSummary(hands.left, new Float32Array(8));
  assert.ok(sBrace[2] < 0.05 && sBrace[6] > 0.45, `Fall-arrest BRACE_OPEN must extend & splay fingers: ${[...sBrace].map(v => v.toFixed(2))}`);
});

test('Policy architecture enforces bit-exact bilateral left-right mirror symmetry across all 108 obs and 41 joints', () => {
  assert.equal(HUMAN_BIPED_TORQUE_WEIGHTS.length, BIPED_WEIGHT_FLOATS);
  const obs = new Float32Array(BIPED_OBS_DIM);
  const obsM = new Float32Array(BIPED_OBS_DIM);
  for (let i = 0; i < BIPED_OBS_DIM; i++) obs[i] = Math.sin(i * 1.7 + 0.3) * 0.5;
  for (let i = 0; i < BIPED_OBS_DIM; i++) obsM[i] = obs[BIPED_OBS_MIRROR_IDX[i]] * BIPED_OBS_MIRROR_SIGN[i];

  const t1 = new Float32Array(BIPED_ACT_DIM), a1 = new Float32Array(BIPED_ACT_DIM);
  const t2 = new Float32Array(BIPED_ACT_DIM), a2 = new Float32Array(BIPED_ACT_DIM);
  evaluateBipedTorquePolicy(obs, HUMAN_BIPED_TORQUE_WEIGHTS, t1, a1, 0.9, 1.8, 0.5, 0.16);
  evaluateBipedTorquePolicy(obsM, HUMAN_BIPED_TORQUE_WEIGHTS, t2, a2, 0.9 + Math.PI, 1.8, -0.5, -0.16);
  for (let k = 0; k < BIPED_ACT_DIM; k++) {
    const wantA = BIPED_JOINT_MIRROR_SIGN[k] * a1[BIPED_JOINT_MIRROR_IDX[k]];
    const wantQ = BIPED_JOINT_MIRROR_SIGN[k] * t1[BIPED_JOINT_MIRROR_IDX[k]];
    assert.ok(Math.abs(a2[k] - wantA) < 1e-6, `Mirror action mismatch at joint ${k}: ${a2[k]} vs ${wantA}`);
    assert.ok(Math.abs(t2[k] - wantQ) < 1e-6, `Mirror CPG target mismatch at joint ${k}: ${t2[k]} vs ${wantQ}`);
  }
});

test('Trained 91-DOF zero-clip policy sustains standing, walk, run, turning, wave balance, payload carrying, and genuine push toppling', () => {
  // 1. Quiet upright standing (4.0 s)
  const standCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  for (let k = 0; k < 240; k++) {
    stepBipedTorqueController(standCtrl, { cmdSpeed: 0, desiredHeading: 0 }, 1 / 60);
  }
  assert.equal(standCtrl.state.fallen, false, 'Trained policy must stand balanced without falling');
  assert.ok(standCtrl.state.pos[1] > 0.80, `Standing pelvis height should stay > 0.80 m, got ${standCtrl.state.pos[1].toFixed(3)}`);

  // 2. Standstill-initiated walking (v=0 -> 1.6 m/s over 4.0 s purely from foot-sole Coulomb friction!)
  const walkCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  let stepsL = 0, stepsR = 0, prevL = false, prevR = false;
  let wOppXY = 0, wOppXX = 0, wOppYY = 0, wMaxArmSwing = 0;
  for (let k = 0; k < 240; k++) {
    stepBipedTorqueController(walkCtrl, { cmdSpeed: 1.6, desiredHeading: 0 }, 1 / 60);
    if (walkCtrl.state.footContactL && !prevL) stepsL++;
    if (walkCtrl.state.footContactR && !prevR) stepsR++;
    prevL = walkCtrl.state.footContactL; prevR = walkCtrl.state.footContactR;
    if (k >= 90) {
      const ws = walkCtrl.state;
      const wh = Math.atan2(ws.R_w[2], ws.R_w[8]), wch = Math.cos(wh), wsh = Math.sin(wh);
      const legD = (ws.footPosL[0] - ws.footPosR[0]) * wsh + (ws.footPosL[2] - ws.footPosR[2]) * wch;
      const armD = (ws.handPosL[0] - ws.handPosR[0]) * wsh + (ws.handPosL[2] - ws.handPosR[2]) * wch;
      wOppXY += legD * armD; wOppXX += legD * legD; wOppYY += armD * armD;
      wMaxArmSwing = Math.max(wMaxArmSwing, Math.abs(armD));
    }
  }
  const walkArmCorr = wOppXY / Math.sqrt(Math.max(1e-6, wOppXX * wOppYY));
  assert.equal(walkCtrl.state.fallen, false, 'Trained policy must initiate and sustain walk from standstill');
  assert.ok(walkCtrl.state.pos[2] > 3.5, `Walk must cover > 3.5 m forward in 4 s purely via foot friction, got ${walkCtrl.state.pos[2].toFixed(2)} m`);
  assert.ok(stepsL >= 2 && stepsR >= 2, `Expected alternating footsteps on both feet, got L=${stepsL}, R=${stepsR}`);
  assert.ok(walkArmCorr < -0.60, `Walking arms must swing in natural opposition to legs (expected r < -0.60, got ${walkArmCorr.toFixed(3)})`);
  assert.ok(wMaxArmSwing > 0.25, `Walking opposite arm swing amplitude must be > 0.25 m, got ${wMaxArmSwing.toFixed(3)} m`);

  // 3. Standstill-initiated athletic running (v=0 -> 3.6 m/s over 4.0 s!)
  const runCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  let rOppXY = 0, rOppXX = 0, rOppYY = 0;
  for (let k = 0; k < 240; k++) {
    stepBipedTorqueController(runCtrl, { cmdSpeed: 3.6, desiredHeading: 0 }, 1 / 60);
    if (k >= 90) {
      const rs = runCtrl.state;
      const rh = Math.atan2(rs.R_w[2], rs.R_w[8]), rch = Math.cos(rh), rsh = Math.sin(rh);
      const legD = (rs.footPosL[0] - rs.footPosR[0]) * rsh + (rs.footPosL[2] - rs.footPosR[2]) * rch;
      const armD = (rs.handPosL[0] - rs.handPosR[0]) * rsh + (rs.handPosL[2] - rs.handPosR[2]) * rch;
      rOppXY += legD * armD; rOppXX += legD * legD; rOppYY += armD * armD;
    }
  }
  const runArmCorr = rOppXY / Math.sqrt(Math.max(1e-6, rOppXX * rOppYY));
  assert.equal(runCtrl.state.fallen, false, 'Trained policy must sustain athletic running from standstill');
  assert.ok(runCtrl.state.pos[2] > 6.0, `Run must cover > 6.0 m forward in 4 s, got ${runCtrl.state.pos[2].toFixed(2)} m`);
  assert.ok(runArmCorr < -0.60, `Running arms must pump in natural opposition to legs (expected r < -0.60, got ${runArmCorr.toFixed(3)})`);

  // 4. Rolling ship-deck wave balancing (±7 deg swell!)
  const waveCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  for (let k = 0; k < 240; k++) {
    const wr = Math.sin(waveCtrl.state.time * 4.2) * 0.12;
    stepBipedTorqueController(waveCtrl, {
      cmdSpeed: 1.5,
      desiredHeading: 0,
      gravity: [-WORLD_GRAVITY_MPS2 * Math.sin(wr), -WORLD_GRAVITY_MPS2 * Math.cos(wr), 0],
    }, 1 / 60);
  }
  assert.equal(waveCtrl.state.fallen, false, 'Trained policy must balance on rolling ±7 deg deck waves');

  // 5. Carried-object physical mass (10 kg water bucket in right hand increases total ground reaction force!)
  const carryCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  setBipedPayload(carryCtrl.state, { rightKg: 10 });
  let forceSum = 0;
  for (let k = 0; k < 120; k++) {
    stepBipedTorqueController(carryCtrl, { cmdSpeed: 0, desiredHeading: 0 }, 1 / 60);
    if (k >= 60) forceSum += carryCtrl.state.footForceL + carryCtrl.state.footForceR;
  }
  const meanWeightN = forceSum / 60;
  assert.equal(carryCtrl.state.fallen, false, 'Trained policy stays upright carrying 10 kg bucket in right hand');
  assert.ok(meanWeightN > 76 * 9.81 + 60, `10 kg right-hand payload must add real weight to foot normal force (got ${meanWeightN.toFixed(0)} N)`);

  // 6. Massive cannon-blast lateral shove genuinely topples the floating-base body!
  const shoveCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  for (let k = 0; k < 120; k++) {
    const ext = k >= 20 && k < 42 ? [680, 0, 0] : null;
    stepBipedTorqueController(shoveCtrl, { cmdSpeed: 0, desiredHeading: 0, externalForcePelvis: ext }, 1 / 60);
  }
  assert.equal(shoveCtrl.state.fallen, true, 'Massive 680 N lateral blast must genuinely topple the biped');

  // 7. Physical 3-DOF skull eye pose & 87-float (11-Op) 91-DOF GPU payload validity
  const eye = getBipedHeadEyeWorld(walkCtrl);
  assert.ok(Number.isFinite(eye.x) && eye.y > 1.35 && Number.isFinite(eye.z));
  const payload = packBipedTorquePosePayload(walkCtrl, [walkCtrl.state.pos[0], 0, walkCtrl.state.pos[2]], 0);
  assert.equal(payload.length, BIPED_TORQUE_PAYLOAD_FLOATS);
  for (let i = 0; i < payload.length; i++) assert.ok(Number.isFinite(payload[i]), `Payload float ${i} must be finite`);
});

test('crewSolveWGSL integrates 91-DOF CREW_SOLVE_OP.torquePose (11 Ops) within TBDR <= 8 storage buffers and zero discard', () => {
  assert.equal(CREW_SOLVE_OP.torquePose, 22);
  const wgsl = crewSolveWGSL({ brokenAngle: 0.45, crushedScale: [1.1, 0.4, 1.1] });
  assert.match(wgsl, /fn torquePose\(k: u32\)/);
  assert.match(wgsl, /fn applyDexterousHand\(/);
  assert.match(wgsl, /case 22u \{ torquePose\(k\); k \+= 11u; \}/);
  const storageBindings = wgsl.match(/@binding\(\d+\)\s+var<storage/g) ?? [];
  assert.ok(storageBindings.length <= 8, `TBDR limit violated: ${storageBindings.length} storage buffers`);
  assert.ok(!/\bdiscard\s*;/.test(wgsl), 'crewSolveWGSL must contain zero discard');
});
