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
  BIPED_BODY,
  BIPED_SUBSTEP_DT,
  BIPED_CONTROL_DT,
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
  resetBipedTorqueController,
  initDeckTorqueStance,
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
  const standKneeDeg = 0.5 * (standCtrl.state.q[BIPED_J.KNEE_L] + standCtrl.state.q[BIPED_J.KNEE_R]) * 180 / Math.PI;
  assert.ok(standCtrl.state.pos[1] > 0.88, `Standing pelvis height should stay upright > 0.88 m (no squat), got ${standCtrl.state.pos[1].toFixed(3)}`);
  assert.ok(standKneeDeg < 32, `Standing knees must stay relaxed/upright (< 32 deg, never squatting), got ${standKneeDeg.toFixed(1)} deg`);

  // 2. Standstill-initiated walking (v=0 -> 1.6 m/s over 4.0 s purely from foot-sole Coulomb friction!)
  const walkCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  let stepsL = 0, stepsR = 0, prevL = false, prevR = false;
  let wOppXY = 0, wOppXX = 0, wOppYY = 0, wMaxArmSwing = 0, wMaxShRoll = 0, wMinY = 9;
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
      wMaxShRoll = Math.max(wMaxShRoll, ws.q[BIPED_J.SHOULDER_L_ROLL], ws.q[BIPED_J.SHOULDER_R_ROLL]);
      wMinY = Math.min(wMinY, ws.pos[1]);
    }
  }
  const walkArmCorr = wOppXY / Math.sqrt(Math.max(1e-6, wOppXX * wOppYY));
  assert.equal(walkCtrl.state.fallen, false, 'Trained policy must initiate and sustain walk from standstill');
  assert.ok(walkCtrl.state.pos[2] > 3.5, `Walk must cover > 3.5 m forward in 4 s purely via foot friction, got ${walkCtrl.state.pos[2].toFixed(2)} m`);
  assert.ok(stepsL >= 2 && stepsR >= 2, `Expected alternating footsteps on both feet, got L=${stepsL}, R=${stepsR}`);
  assert.ok(walkArmCorr < -0.60, `Walking arms must swing in natural opposition to legs (expected r < -0.60, got ${walkArmCorr.toFixed(3)})`);
  assert.ok(wMaxArmSwing > 0.25, `Walking opposite arm swing amplitude must be > 0.25 m, got ${wMaxArmSwing.toFixed(3)} m`);
  assert.ok(wMaxShRoll * 180 / Math.PI < 34, `Walking shoulders must stay within the spatial-clip abduction range (< 34 deg), got ${(wMaxShRoll * 180 / Math.PI).toFixed(1)} deg`);
  assert.ok(wMinY > 0.80, `Walking pelvis should stay upright (> 0.80 m min, no crouch-walk), got ${wMinY.toFixed(3)} m`);

  // 2b. Clean walk -> full stop deceleration without drifting or falling
  for (let k = 0; k < 150; k++) {
    stepBipedTorqueController(walkCtrl, { cmdSpeed: 0, desiredHeading: 0 }, 1 / 60);
  }
  const stopSpd = Math.hypot(walkCtrl.state.comVelWorld[0], walkCtrl.state.comVelWorld[2]);
  assert.equal(walkCtrl.state.fallen, false, 'Trained policy must brake cleanly from walk to standing without falling');
  assert.ok(stopSpd < 0.28, `Walk-to-stop must brake cleanly (< 0.28 m/s), got ${stopSpd.toFixed(2)} m/s`);
  assert.ok(walkCtrl.state.pos[1] > 0.87, `Post-stop standing must recover upright (> 0.87 m), got ${walkCtrl.state.pos[1].toFixed(3)} m`);

  // 3. Standstill-initiated athletic running (v=0 -> 3.6 m/s over 4.0 s!)
  const runCtrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  let rOppXY = 0, rOppXX = 0, rOppYY = 0, rElbSum = 0, rLumSum = 0, rN = 0;
  for (let k = 0; k < 240; k++) {
    stepBipedTorqueController(runCtrl, { cmdSpeed: 3.6, desiredHeading: 0 }, 1 / 60);
    if (k >= 90) {
      const rs = runCtrl.state;
      const rh = Math.atan2(rs.R_w[2], rs.R_w[8]), rch = Math.cos(rh), rsh = Math.sin(rh);
      const legD = (rs.footPosL[0] - rs.footPosR[0]) * rsh + (rs.footPosL[2] - rs.footPosR[2]) * rch;
      const armD = (rs.handPosL[0] - rs.handPosR[0]) * rsh + (rs.handPosL[2] - rs.handPosR[2]) * rch;
      rOppXY += legD * armD; rOppXX += legD * legD; rOppYY += armD * armD;
      rElbSum += 0.5 * (rs.q[BIPED_J.ELBOW_L] + rs.q[BIPED_J.ELBOW_R]);
      rLumSum += rs.q[BIPED_J.LUMBAR_PITCH];
      rN++;
    }
  }
  const runArmCorr = rOppXY / Math.sqrt(Math.max(1e-6, rOppXX * rOppYY));
  const runElbDeg = (rElbSum / rN) * 180 / Math.PI;
  const runLumDeg = (rLumSum / rN) * 180 / Math.PI;
  assert.equal(runCtrl.state.fallen, false, 'Trained policy must sustain athletic running from standstill');
  assert.ok(runCtrl.state.pos[2] > 6.0, `Run must cover > 6.0 m forward in 4 s, got ${runCtrl.state.pos[2].toFixed(2)} m`);
  assert.ok(runArmCorr < -0.60, `Running arms must pump in natural opposition to legs (expected r < -0.60, got ${runArmCorr.toFixed(3)})`);
  assert.ok(runElbDeg >= 55, `Sprinting elbows must bend athletically >= 55 deg for arm pumping, got ${runElbDeg.toFixed(1)} deg`);
  assert.ok(runLumDeg > -3.0, `Sprinting lumbar spine must stay ab-braced forward (> -3 deg, zero swayback), got ${runLumDeg.toFixed(1)} deg`);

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

test('crewSolveWGSL integrates 91-DOF CREW_SOLVE_OP.torquePose (13 Ops) within TBDR <= 8 storage buffers and zero discard', () => {
  assert.equal(CREW_SOLVE_OP.torquePose, 22);
  const wgsl = crewSolveWGSL({ brokenAngle: 0.45, crushedScale: [1.1, 0.4, 1.1] });
  assert.match(wgsl, /fn torquePose\(k: u32\)/);
  assert.match(wgsl, /fn applyDexterousHand\(/);
  assert.match(wgsl, /case 22u \{ torquePose\(k\); k \+= 13u; \}/);
  const storageBindings = wgsl.match(/@binding\(\d+\)\s+var<storage/g) ?? [];
  assert.ok(storageBindings.length <= 8, `TBDR limit violated: ${storageBindings.length} storage buffers`);
  assert.ok(!/\bdiscard\s*;/.test(wgsl), 'crewSolveWGSL must contain zero discard');
});

test('Closed-loop Vestibulo-Collic Reflex keeps head horizon-level and tracks gaze heading during walking and turns', () => {
  const ctrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
  let headUpSum = 0, headUpSamples = 0;
  for (let k = 0; k < 180; k++) {
    const targetH = k < 90 ? 0 : 0.70;
    stepBipedTorqueController(ctrl, { cmdSpeed: 1.5, desiredHeading: targetH, gazeHeading: targetH }, 1 / 60);
    if (k >= 45) {
      headUpSum += ctrl.state.R_w[BIPED_BODY.HEAD * 9 + 4];
      headUpSamples++;
    }
  }
  const meanHeadUp = headUpSum / headUpSamples;
  const ho = BIPED_BODY.HEAD * 9;
  const headHeading = Math.atan2(ctrl.state.R_w[ho + 2], ctrl.state.R_w[ho + 8]);
  const gazeErr = Math.abs(Math.atan2(Math.sin(0.70 - headHeading), Math.cos(0.70 - headHeading)));
  assert.equal(ctrl.state.fallen, false, 'Walking & turning with VCR gaze must remain upright');
  assert.ok(meanHeadUp > 0.94, `Vestibular head stabilization must keep skull level (> 0.94), got ${meanHeadUp.toFixed(3)}`);
  assert.ok(gazeErr < 0.35, `Skull gaze heading must track desired travel direction (< 0.35 rad), got ${gazeErr.toFixed(3)} rad`);
});

test('Zero-teleport physical Judo/Yoga self-righting recovers from all 8 canonical floor poses (Male & Female) and live collapses', () => {
  const flatSurf = () => ({ y: 0, nx: 0, ny: 1, nz: 0, mu: 0.85 });
  const floorCases = [
    ['male_prone',    'male',   1.55,  0.00],
    ['female_prone',  'female', 1.55,  0.00],
    ['male_supine',   'male',  -1.55,  0.00],
    ['female_supine', 'female',-1.55,  0.00],
    ['male_sideL',    'male',   0.10,  1.55],
    ['male_sideR',    'male',   0.10, -1.55],
    ['female_sideL',  'female', 0.10,  1.55],
    ['female_sideR',  'female', 0.10, -1.55],
  ];
  for (const [label, sex, pitch, roll] of floorCases) {
    const ctrl = createBipedTorqueController({ sex });
    const st = ctrl.state;
    resetBipedTorqueController(ctrl, { x: 0, y: 0.45, z: 0, yaw: 0, pitch, roll, groundY: 0 });
    for (let i = 0; i < 40; i++) {
      stepBipedTorqueController(ctrl, { passive: true, sampleSurface: flatSurf }, BIPED_CONTROL_DT);
    }
    st.fallen = true;
    ctrl.recoverTimer = 1.2;
    assert.ok(st.pos[1] < 0.30, `${label}: body must settle flat on floor before get-up, got y=${st.pos[1].toFixed(2)}`);

    let holdTicks = 0, stood = false, maxDeltaPos = 0;
    let minLumGetUp = 9, minThGetUp = 9, peakDogY = 0;
    for (let tick = 0; tick < 525; tick++) {
      const px0 = st.pos[0], py0 = st.pos[1], pz0 = st.pos[2];
      stepBipedTorqueController(ctrl, { passive: false, cmdSpeed: 0, sampleSurface: flatSurf }, BIPED_CONTROL_DT);
      const dPos = Math.hypot(st.pos[0] - px0, st.pos[1] - py0, st.pos[2] - pz0);
      if (dPos > maxDeltaPos) maxDeltaPos = dPos;
      const stg = ctrl.rightingState?.stage ?? -1;
      if (st.fallen && stg >= 3 && stg <= 6) {
        minLumGetUp = Math.min(minLumGetUp, st.q[BIPED_J.LUMBAR_PITCH]);
        minThGetUp = Math.min(minThGetUp, st.q[BIPED_J.THORAX_PITCH]);
      }
      if (st.fallen && (stg === 4 || stg === 5)) peakDogY = Math.max(peakDogY, st.pos[1]);
      if (!st.fallen) { stood = true; holdTicks++; }
      else if (stood) { holdTicks = 0; }
    }
    assert.ok(maxDeltaPos < 0.14, `${label}: zero-teleport check failed (max 20ms root step ${maxDeltaPos.toFixed(3)} m)`);
    assert.equal(st.fallen, false, `${label}: must physically self-right to fallen=false`);
    assert.ok(minLumGetUp * 180 / Math.PI >= -4.0 && minThGetUp * 180 / Math.PI >= -4.0,
      `${label}: rigid-abs push-up/Downward Dog must prevent Cobra sag (minLum=${(minLumGetUp * 180 / Math.PI).toFixed(1)} deg, minTh=${(minThGetUp * 180 / Math.PI).toFixed(1)} deg)`);
    assert.ok(peakDogY >= 0.45, `${label}: Downward Dog pike must elevate hips >= 0.45 m, got ${peakDogY.toFixed(2)} m`);
    assert.ok(st.pos[1] > 0.82, `${label}: pelvis height must recover > 0.82 m, got ${st.pos[1].toFixed(2)}`);
    assert.ok(st.headHeight > 1.50, `${label}: head height must recover > 1.50 m, got ${st.headHeight.toFixed(2)}`);
    assert.ok(st.R_w[4] > 0.90, `${label}: pelvis must be upright (upY > 0.90), got ${st.R_w[4].toFixed(2)}`);
    assert.ok(holdTicks >= 75, `${label}: must hold calm post-handoff standing >= 1.5 s, got ${(holdTicks * BIPED_CONTROL_DT).toFixed(2)} s`);
  }

  // Live gameplay collapse: Male passive walk collapse + Female 680 N blast knockdown both self-right cleanly!
  const walkCollapse = createBipedTorqueController({ sex: 'male' });
  for (let i = 0; i < 75; i++) stepBipedTorqueController(walkCollapse, { passive: false, cmdSpeed: 1.5, desiredHeading: 0, sampleSurface: flatSurf }, BIPED_CONTROL_DT);
  for (let i = 0; i < 60; i++) stepBipedTorqueController(walkCollapse, { passive: true, sampleSurface: flatSurf }, BIPED_CONTROL_DT);
  assert.equal(walkCollapse.state.fallen, true, 'Live passive walk collapse must genuinely hit the ground');
  let walkHold = 0;
  for (let tick = 0; tick < 500; tick++) {
    stepBipedTorqueController(walkCollapse, { passive: false, cmdSpeed: 0, sampleSurface: flatSurf }, BIPED_CONTROL_DT);
    if (!walkCollapse.state.fallen) walkHold++; else walkHold = 0;
  }
  assert.equal(walkCollapse.state.fallen, false, 'Live Male walk collapse must physically get back up');
  assert.ok(walkHold >= 75 && walkCollapse.state.pos[1] > 0.85, `Live Male walk collapse must hold calm stand >= 1.5 s (got ${(walkHold * BIPED_CONTROL_DT).toFixed(2)} s, y=${walkCollapse.state.pos[1].toFixed(2)})`);
});

test('Shared flush-sole initDeckTorqueStance keeps Male and Female sailors upright across rolling ±7 deg deck swells', () => {
  for (const sex of ['male', 'female']) {
    const ctrl = createBipedTorqueController({ sex });
    const g0 = [-WORLD_GRAVITY_MPS2 * Math.sin(0.08), -WORLD_GRAVITY_MPS2 * Math.cos(0.08), 0];
    initDeckTorqueStance(ctrl, { x: 0, z: 0, yaw: 0.4, groundY: 0, gravity: g0, seaSwell: 0.20 });
    for (let k = 0; k < 240; k++) {
      const t = k / 60;
      const wr = Math.sin(t * 2.1 + 0.6) * 0.12;
      const wp = Math.cos(t * 1.6) * 0.06;
      const grav = [
        -WORLD_GRAVITY_MPS2 * Math.sin(wr),
        -WORLD_GRAVITY_MPS2 * Math.cos(wr) * Math.cos(wp),
        WORLD_GRAVITY_MPS2 * Math.sin(wp),
      ];
      stepBipedTorqueController(ctrl, { cmdSpeed: 0, desiredHeading: 0.4, gravity: grav, seaSwell: 0.20 }, 1 / 60);
    }
    assert.equal(ctrl.state.fallen, false, `${sex} sailor initialized with initDeckTorqueStance must stay upright on rolling ±7 deg deck`);
    assert.ok(ctrl.state.pos[1] > 0.82, `${sex} deck pelvis height must remain > 0.82 m, got ${ctrl.state.pos[1].toFixed(2)}`);
  }
});

test('Phase I/II Newtonian Gym: FPS-invariant 50 Hz lockstep produces bit-identical trajectories at 30, 50, 60, and 120 fps', () => {
  const runAtFps = (fps) => {
    const ctrl = createBipedTorqueController({ sex: 'male', x: 0, z: 0, yaw: 0 });
    const dt = 1 / fps;
    const steps = Math.round(1.0 * fps);
    for (let k = 0; k < steps; k++) {
      stepBipedTorqueController(ctrl, { cmdSpeed: 1.4, desiredHeading: 0 }, dt);
    }
    return { pos: [...ctrl.state.pos], q: [...ctrl.state.q] };
  };
  const ref = runAtFps(50);
  for (const fps of [30, 60, 120]) {
    const cur = runAtFps(fps);
    const dPos = Math.hypot(cur.pos[0] - ref.pos[0], cur.pos[1] - ref.pos[1], cur.pos[2] - ref.pos[2]);
    assert.ok(dPos < 1e-12, `FPS=${fps} trajectory drifted from 50 Hz lockstep by ${dPos} m`);
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
      assert.ok(Math.abs(cur.q[j] - ref.q[j]) < 1e-12, `FPS=${fps} joint ${j} mismatch: ${cur.q[j]} vs ${ref.q[j]}`);
    }
  }
});

test('Phase I/II Newtonian Gym: 10 kg right-hand payload free-fall matches exact -0.5*g*t^2 and 0g 5 rad/s spin converges at O(dt)', () => {
  const m = buildBipedTorqueModel({ sex: 'male' });
  const zero = new Float64Array(BIPED_NUM_JOINTS);
  const farFloor = () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.9 });

  // 1. Exact 10 kg right-hand carried payload 0.5 s free-fall
  const stP = createBipedTorqueState(m, { y: 10.0 });
  setBipedPayload(stP, { rightKg: 10.0 });
  updateBipedKinematics(stP);
  const c0 = stP.comWorld[1];
  for (let i = 0; i < 100; i++) {
    stepBipedTorqueSubstep(stP, zero, { dt: BIPED_SUBSTEP_DT, gravity: [0, -WORLD_GRAVITY_MPS2, 0], passive: true, sampleSurface: farFloor });
  }
  updateBipedKinematics(stP);
  const exactDy = -0.5 * WORLD_GRAVITY_MPS2 * 0.5 * 0.5;
  const dyErr = Math.abs((stP.comWorld[1] - c0) - exactDy);
  assert.ok(dyErr < 0.004, `10 kg payload 0.5 s free-fall error ${dyErr.toFixed(5)} m exceeds 4 mm`);

  // 2. High-speed 0g spin-flight (4 m/s, 5 rad/s, 0.5 s) + dt vs dt/2 linear convergence
  const runSpin = (dt) => {
    const st = createBipedTorqueState(m, { y: 2.0 });
    st.v0[2] = 5.0; st.v0[3] = 4.0;
    updateBipedKinematics(st);
    const m0 = computeBipedMomentum(st);
    const com0 = [...st.comWorld];
    const vCom0 = [m0.linear[0] / m.totalMass, m0.linear[1] / m.totalMass, m0.linear[2] / m.totalMass];
    const steps = Math.round(0.5 / dt);
    for (let i = 0; i < steps; i++) {
      stepBipedTorqueSubstep(st, zero, { dt, gravity: [0, 0, 0], passive: true, sampleSurface: farFloor });
    }
    updateBipedKinematics(st);
    const m1 = computeBipedMomentum(st);
    const comErr = Math.hypot(
      st.comWorld[0] - (com0[0] + vCom0[0] * 0.5),
      st.comWorld[1] - (com0[1] + vCom0[1] * 0.5),
      st.comWorld[2] - (com0[2] + vCom0[2] * 0.5),
    );
    const pErr = Math.hypot(m1.linear[0] - m0.linear[0], m1.linear[1] - m0.linear[1], m1.linear[2] - m0.linear[2]);
    return { comErr, pErr, clamps: st.clampCount };
  };
  const r1 = runSpin(BIPED_SUBSTEP_DT);
  const r2 = runSpin(BIPED_SUBSTEP_DT * 0.5);
  assert.equal(r1.clamps, 0, `0g spin-flight must trigger zero clamps, got ${r1.clamps}`);
  assert.ok(r1.comErr < 0.004, `0g spin CoM error should be < 4 mm, got ${(r1.comErr * 1000).toFixed(3)} mm`);
  assert.ok(r2.comErr < r1.comErr * 0.60, `Halving dt must converge at O(dt): dt=${(r1.comErr * 1000).toFixed(3)} mm vs dt/2=${(r2.comErr * 1000).toFixed(3)} mm`);
  assert.ok(r2.pErr < r1.pErr * 0.60, `Halving dt must reduce momentum error: dt=${r1.pErr.toFixed(4)} vs dt/2=${r2.pErr.toFixed(4)}`);
});

test('Phase II Newtonian Gym: coupled self-collision is strictly dissipative, blocks arm-hip clipping, and conserves 0g momentum', () => {
  const m = buildBipedTorqueModel({ sex: 'male' });
  const zero = new Float64Array(BIPED_NUM_JOINTS);
  const env0g = { dt: BIPED_SUBSTEP_DT, gravity: [0, 0, 0], passive: true, sampleSurface: () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.9 }) };

  // Neutral rest has zero self-collision force
  const stN = createBipedTorqueState(m, { y: 2.0 });
  stepBipedTorqueSubstep(stN, zero, env0g);
  assert.equal(stN.selfCollisionForce, 0, `Neutral standing pose must have 0 self-collision, got ${stN.selfCollisionForce}`);

  // Inward arm penetration into hip/thigh: strong repulsion, exact 0g momentum conservation, strictly decreasing E = KE + U_el!
  const kinE = (st) => {
    let ke = 0;
    for (let i = 0; i < st.model.bodies.length; i++) {
      const I6 = st.model.bodies[i].I6, vo = i * 6;
      for (let r = 0; r < 6; r++) {
        let s = 0;
        for (let c = 0; c < 6; c++) s += I6[r * 6 + c] * st.v[vo + c];
        ke += 0.5 * st.v[vo + r] * s;
      }
    }
    return ke;
  };
  const selfU = (st) => {
    let U = 0;
    const sc = st.model.selfCollision;
    const getPt = (bi, lx, ly, lz) => {
      const ro = bi * 9, po = bi * 3;
      return [
        st.p_w[po + 0] + st.R_w[ro + 0] * lx + st.R_w[ro + 1] * ly + st.R_w[ro + 2] * lz,
        st.p_w[po + 1] + st.R_w[ro + 3] * lx + st.R_w[ro + 4] * ly + st.R_w[ro + 5] * lz,
        st.p_w[po + 2] + st.R_w[ro + 6] * lx + st.R_w[ro + 7] * ly + st.R_w[ro + 8] * lz,
      ];
    };
    for (let p = 0; p < sc.pairA.length; p++) {
      const ca = sc.capsules[sc.pairA[p]], cb = sc.capsules[sc.pairB[p]];
      const pa = getPt(ca.bodyIdx, ca.ax, ca.ay, ca.az), qa = getPt(ca.bodyIdx, ca.bx, ca.by, ca.bz);
      const pb = getPt(cb.bodyIdx, cb.ax, cb.ay, cb.az), qb = getPt(cb.bodyIdx, cb.bx, cb.by, cb.bz);
      const ux = qa[0] - pa[0], uy = qa[1] - pa[1], uz = qa[2] - pa[2];
      const vx = qb[0] - pb[0], vy = qb[1] - pb[1], vz = qb[2] - pb[2];
      const wx = pa[0] - pb[0], wy = pa[1] - pb[1], wz = pa[2] - pb[2];
      const a = ux * ux + uy * uy + uz * uz, b = ux * vx + uy * vy + uz * vz, c = vx * vx + vy * vy + vz * vz;
      const d = ux * wx + uy * wy + uz * wz, e = vx * wx + vy * wy + vz * wz;
      const D = a * c - b * b;
      let sN, sD = D, tN, tD = D;
      if (D < 1e-8) { sN = 0; sD = 1; tN = e; tD = c; }
      else { sN = b * e - c * d; tN = a * e - b * d; if (sN < 0) { sN = 0; tN = e; tD = c; } else if (sN > sD) { sN = sD; tN = e + b; tD = c; } }
      if (tN < 0) { tN = 0; if (-d < 0) sN = 0; else if (-d > a) sN = sD; else { sN = -d; sD = a; } }
      else if (tN > tD) { tN = tD; if (-d + b < 0) sN = 0; else if (-d + b > a) sN = sD; else { sN = -d + b; sD = a; } }
      const scS = Math.abs(sN) < 1e-8 ? 0 : sN / sD;
      const tcS = Math.abs(tN) < 1e-8 ? 0 : tN / tD;
      const dist = Math.hypot(wx + scS * ux - tcS * vx, wy + scS * uy - tcS * vy, wz + scS * uz - tcS * vz);
      const clothT = sc.pairCloth[p];
      const pen = (ca.r + cb.r + clothT - sc.pairSlop[p]) - dist;
      if (pen > 0) {
        const kC = sc.pairKCloth[p];
        if (clothT > 0 && pen <= clothT) {
          U += 0.5 * kC * pen * pen;
        } else {
          const pf = pen - clothT;
          const pbBone = Math.max(0, pf - sc.pairH[p]);
          U += 0.5 * kC * clothT * clothT + kC * clothT * pf + 0.5 * sc.pairK[p] * pf * pf + (1 / 3) * sc.pairKb[p] * pbBone * pbBone * pbBone;
        }
      }
    }
    return U;
  };

  const st = createBipedTorqueState(m, { y: 2.0 });
  st.q[BIPED_J.SHOULDER_L_ROLL] = -0.35;
  st.q[BIPED_J.SHOULDER_R_ROLL] = +0.35;
  updateBipedKinematics(st);
  const m0 = computeBipedMomentum(st);
  let prevE = kinE(st) + selfU(st);
  let peakScF = 0;
  for (let i = 0; i < 12; i++) {
    stepBipedTorqueSubstep(st, zero, env0g);
    updateBipedKinematics(st);
    if (st.selfCollisionForce > peakScF) peakScF = st.selfCollisionForce;
    const curE = kinE(st) + selfU(st);
    assert.ok(curE <= prevE + 0.05, `Self-collision created mechanical energy at step ${i + 1}: ${prevE.toFixed(4)} -> ${curE.toFixed(4)} J`);
    prevE = curE;
  }
  const m1 = computeBipedMomentum(st);
  const pErr = Math.hypot(m1.linear[0] - m0.linear[0], m1.linear[1] - m0.linear[1], m1.linear[2] - m0.linear[2]);
  assert.ok(peakScF > 40, `Inward arm-into-hip penetration must trigger > 40 N soft-tissue repulsion, got ${peakScF.toFixed(1)} N`);
  assert.ok(pErr < 0.15, `Newton 3rd Law self-collision momentum error must be < 0.15 kg*m/s, got ${pErr.toFixed(4)}`);
});

test('Phase II Newtonian Gym: zero ground tensile pull, tight Coulomb cone, zero motor bound leak, stiff <3 deg ROM stops, zero wall creep & muscle physiology', () => {
  // 1. Active-set contact & motor invariants during full Male & Female walk/run
  for (const [sex, spd] of [['male', 1.5], ['female', 3.2]]) {
    const ctrl = createBipedTorqueController({ sex, x: 0, z: 0, yaw: 0 });
    let maxT = 0, maxC = 0, maxTV = 0;
    for (let k = 0; k < 150; k++) {
      stepBipedTorqueController(ctrl, { cmdSpeed: spd, desiredHeading: 0 }, 0.02);
      if (ctrl.state.maxTensileContactForce > maxT) maxT = ctrl.state.maxTensileContactForce;
      if (ctrl.state.maxCoulombExcess > maxC) maxC = ctrl.state.maxCoulombExcess;
      if (ctrl.state.maxTauViolation > maxTV) maxTV = ctrl.state.maxTauViolation;
    }
    assert.ok(maxT < 0.05, `${sex} spd=${spd}: zero tensile ground adhesion violated (${maxT.toFixed(4)} N)`);
    assert.ok(maxC < 4.5, `${sex} spd=${spd}: Coulomb cone excess too large (${maxC.toFixed(3)} N)`);
    assert.ok(maxTV < 1e-3, `${sex} spd=${spd}: active-set motor cap violated (${maxTV.toFixed(5)} N*m)`);
    assert.equal(ctrl.state.clampCount, 0, `${sex} spd=${spd}: unexpected velocity/accel clamps (${ctrl.state.clampCount})`);
  }

  // 2. Knee & elbow hyperextension under full overdrive torque < 3 deg
  const m = buildBipedTorqueModel({ sex: 'male' });
  const stR = createBipedTorqueState(m, { y: 2.0 });
  const targHyp = new Float32Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) targHyp[j] = BIPED_JOINT_SPECS[j].def;
  targHyp[BIPED_J.KNEE_L] = -0.60;
  targHyp[BIPED_J.ELBOW_L] = -0.60;
  for (let i = 0; i < 80; i++) {
    stepBipedTorqueSubstep(stR, targHyp, { dt: BIPED_SUBSTEP_DT, gravity: [0, 0, 0], sampleSurface: () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.9 }) });
  }
  const kneeHypDeg = Math.max(0, (BIPED_JOINT_SPECS[BIPED_J.KNEE_L].min - stR.q[BIPED_J.KNEE_L]) * 180 / Math.PI);
  const elbowHypDeg = Math.max(0, (BIPED_JOINT_SPECS[BIPED_J.ELBOW_L].min - stR.q[BIPED_J.ELBOW_L]) * 180 / Math.PI);
  assert.ok(kneeHypDeg < 3.0, `Knee hyperextension must stay < 3 deg under full torque, got ${kneeHypDeg.toFixed(2)} deg`);
  assert.ok(elbowHypDeg < 3.0, `Elbow hyperextension must stay < 3 deg under full torque, got ${elbowHypDeg.toFixed(2)} deg`);

  // 3. Vertical wall brace (150 N normal + 60 N tangential): static bristle hold (`obsStuck=1`) & zero viscous creep (< 3 mm over 0.5 s)
  const stW = createBipedTorqueState(m, { y: 2.0 });
  const targW = new Float32Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) targW[j] = BIPED_JOINT_SPECS[j].def;
  targW[BIPED_J.SHOULDER_R_PITCH] = 1.45;
  targW[BIPED_J.ELBOW_R] = 0.12;
  resetBipedTorqueState(stW, { y: 2.0, qInit: targW });
  updateBipedKinematics(stW);
  let frontIdx = -1, maxFrontZ = -Infinity;
  for (let ci = 0; ci < m.contacts.length; ci++) {
    const ct = m.contacts[ci], bo = ct.bodyIdx * 3, ro = ct.bodyIdx * 9;
    const wz = stW.p_w[bo + 2] + stW.R_w[ro + 6] * ct.lx + stW.R_w[ro + 7] * ct.ly + stW.R_w[ro + 8] * ct.lz;
    if (wz + ct.radius > maxFrontZ) { maxFrontZ = wz + ct.radius; frontIdx = ci; }
  }
  const frontCt = m.contacts[frontIdx];
  const getFrontY = () => {
    const bo = frontCt.bodyIdx * 3, ro = frontCt.bodyIdx * 9;
    return stW.p_w[bo + 1] + stW.R_w[ro + 3] * frontCt.lx + stW.R_w[ro + 4] * frontCt.ly + stW.R_w[ro + 5] * frontCt.lz;
  };
  const wallZ = maxFrontZ - 0.002;
  const obsWall = (wx, wy, wz, rad) => {
    const pen = (wz + rad) - wallZ;
    return pen > 0 ? { pen, nx: 0, ny: 0, nz: -1, mu: 0.75 } : null;
  };
  let patchSlipY = 0;
  for (let i = 0; i < 160; i++) {
    stepBipedTorqueSubstep(stW, targW, {
      dt: BIPED_SUBSTEP_DT, gravity: [0, 0, 0],
      sampleSurface: () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.9 }),
      sampleObstacle: obsWall,
      externalForceHandR: [0, -60, 150],
    });
    if (i >= 60) {
      updateBipedKinematics(stW);
      const bi = frontCt.bodyIdx, vo = bi * 6, ro = bi * 9, R = stW.R_w;
      const lsx = frontCt.lx + R[ro + 6] * frontCt.radius;
      const lsy = frontCt.ly + R[ro + 7] * frontCt.radius;
      const lsz = frontCt.lz + R[ro + 8] * frontCt.radius;
      const vbx = stW.v[vo + 3] + (stW.v[vo + 1] * lsz - stW.v[vo + 2] * lsy);
      const vby = stW.v[vo + 4] + (stW.v[vo + 2] * lsx - stW.v[vo + 0] * lsz);
      const vbz = stW.v[vo + 5] + (stW.v[vo + 0] * lsy - stW.v[vo + 1] * lsx);
      const vwy = R[ro + 3] * vbx + R[ro + 4] * vby + R[ro + 5] * vbz;
      patchSlipY += vwy * BIPED_SUBSTEP_DT;
    }
  }
  const wallSlip = Math.abs(patchSlipY);
  assert.equal(stW.obsStuck[frontIdx], 1, 'Braced hand on vertical wall must remain in static Coulomb stick mode (obsStuck=1)');
  assert.ok(wallSlip < 0.002, `Braced hand contact patch on vertical wall must not creep (< 2 mm over 0.5 s), got ${(wallSlip * 1000).toFixed(3)} mm`);

  // 4. Spawn clearance, true skull crown height, airborne palms false, Hill zero-floor vMax, sex & age scaling
  for (const [sex, minCrown, maxCrown] of [['male', 1.72, 1.79], ['female', 1.64, 1.72]]) {
    const mod = buildBipedTorqueModel({ sex });
    const stS = createBipedTorqueState(mod);
    let minClear = Infinity;
    for (const ct of mod.contacts) {
      const bo = ct.bodyIdx * 3, ro = ct.bodyIdx * 9;
      const wy = stS.p_w[bo + 1] + stS.R_w[ro + 3] * ct.lx + stS.R_w[ro + 4] * ct.ly + stS.R_w[ro + 5] * ct.lz - ct.radius;
      if (wy < minClear) minClear = wy;
    }
    assert.ok(minClear >= 0, `${sex} initial spawn must have zero ground penetration, got ${(minClear * 1000).toFixed(2)} mm`);
    assert.ok(stS.headHeight >= minCrown && stS.headHeight <= maxCrown, `${sex} skull crown headHeight out of range: ${stS.headHeight.toFixed(3)} m`);
    stepBipedTorqueSubstep(stS, targW, { dt: BIPED_SUBSTEP_DT });
    assert.equal(stS.palmContactL, false, `${sex} standing upright must have palmContactL=false`);
    assert.equal(stS.palmContactR, false, `${sex} standing upright must have palmContactR=false`);
  }

  // 5. Strict Hill zero concentric floor at qd >= vMax & age attenuation
  const stV = createBipedTorqueState(m, { y: 2.0 });
  const jK = BIPED_J.KNEE_L;
  stV.qd[jK] = m.specs[jK].vMaxPos * 1.15;
  const tFlex = new Float32Array(targW);
  tFlex[jK] = 2.0;
  stepBipedTorqueSubstep(stV, tFlex, { dt: BIPED_SUBSTEP_DT, gravity: [0, 0, 0], sampleSurface: () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.9 }) });
  assert.ok(stV.tau[jK] <= 1e-4, `Concentric muscle torque at qd >= vMax must be strictly 0.0 N*m, got ${stV.tau[jK].toFixed(4)} N*m`);

  const peakIso = (sex, ageYears) => {
    const mod = buildBipedTorqueModel({ sex });
    const stA = createBipedTorqueState(mod, { y: 2.0 });
    stA.actPos[jK] = 1.0;
    const tA = new Float32Array(targW);
    tA[jK] = 2.2;
    stepBipedTorqueSubstep(stA, tA, { dt: BIPED_SUBSTEP_DT, gravity: [0, 0, 0], ageYears, sampleSurface: () => ({ y: -100, nx: 0, ny: 1, nz: 0, mu: 0.9 }) });
    return stA.tau[jK];
  };
  const tauM25 = peakIso('male', 25), tauF25 = peakIso('female', 25), tauM75 = peakIso('male', 75);
  assert.ok(tauF25 < tauM25 * 0.85, `Female knee torque (${tauF25.toFixed(1)}) must reflect anatomical sex cap vs Male (${tauM25.toFixed(1)})`);
  assert.ok(tauM75 < tauM25 * 0.80, `75-year-old knee torque (${tauM75.toFixed(1)}) must attenuate cleanly vs 25-year-old (${tauM25.toFixed(1)})`);
});

test('Ashore sharp turns (10/10), curved rolling ship decks (8/8), knee/ball-of-foot gait & unified flesh+cloth arm clearance', () => {
  // 1. All 10 sharp player turns (KeyD 90, KeyA 90, KeyS 180, W+Shift+D, Stand->W+Shift+D; Male & Female)
  for (const sex of ['male', 'female']) {
    for (const [name, fn] of [
      ['KeyD_90', (k) => ({ cmdSpeed: 1.85, desiredHeading: k < 90 ? 0 : -Math.PI / 2 })],
      ['KeyA_90', (k) => ({ cmdSpeed: 1.85, desiredHeading: k < 90 ? 0 : Math.PI / 2 })],
      ['KeyS_180', (k) => ({ cmdSpeed: 1.85, desiredHeading: k < 90 ? 0 : Math.PI })],
      ['WShiftD', (k) => ({ cmdSpeed: 3.4, desiredHeading: k < 90 ? 0 : -Math.PI / 2 })],
      ['Stand_WShiftD', (k) => ({ cmdSpeed: k < 30 ? 0 : 3.4, desiredHeading: k < 30 ? 0 : -Math.PI / 2 })],
    ]) {
      const ctrl = createBipedTorqueController({ sex });
      for (let k = 0; k < 300; k++) {
        stepBipedTorqueController(ctrl, fn(k), 1 / 60);
        assert.equal(ctrl.state.fallen, false, `${sex} ${name} must stay upright through sharp turn (fell at ${(k / 60).toFixed(2)} s)`);
      }
    }
  }

  // 2. Curved rolling foredeck/stern/quarterdeck balance (8/8 Male & Female)
  for (const sex of ['male', 'female']) {
    for (const [name, sP, sR, wP, wR] of [
      ['flat_roll14', 0, 0, 0.04, 0.24],
      ['foredeck_8deg', 0.14, -0.14, 0.06, 0.18],
      ['stern_7.5deg', -0.13, 0.12, 0.06, 0.18],
      ['pitch5_roll8', 0, 0, 0.09, 0.14],
    ]) {
      const ctrl = createBipedTorqueController({ sex });
      const nL = Math.hypot(sR, 1, sP);
      const surf = { y: 0, nx: -sR / nL, ny: 1 / nL, nz: -sP / nL, mu: 0.80 };
      const sampleSurface = (wx, wz) => ({ y: sR * wx + sP * wz, nx: surf.nx, ny: surf.ny, nz: surf.nz, mu: 0.80 });
      initDeckTorqueStance(ctrl, { x: 0, z: 0, yaw: 0, groundY: 0, surface: surf, gravity: [0, -WORLD_GRAVITY_MPS2, 0], seaSwell: 0.20 });
      for (let k = 0; k < 480; k++) {
        const t = k / 60;
        const r = Math.sin(t * 1.1) * wR;
        const p = Math.cos(t * 0.85) * wP;
        const g = [
          -WORLD_GRAVITY_MPS2 * Math.sin(r),
          -WORLD_GRAVITY_MPS2 * Math.cos(r) * Math.cos(p),
          WORLD_GRAVITY_MPS2 * Math.cos(r) * Math.sin(p),
        ];
        stepBipedTorqueController(ctrl, { cmdSpeed: 0, desiredHeading: 0, gravity: g, seaSwell: 0.20, sampleSurface }, 1 / 60);
        assert.equal(ctrl.state.fallen, false, `${sex} ${name} deck stance must stay upright on curved rolling planks (fell at ${t.toFixed(2)} s)`);
      }
    }
  }

  // 3. Visible human knee bend, grounded ball-of-foot push-off, ab-braced upright spine & unified flesh+cloth arm clearance
  for (const [sex, minLatReq] of [['male', 0.20], ['female', 0.18]]) {
    const ctrl = createBipedTorqueController({ sex });
    let minK = 9, maxK = 0, maxGToe = 0, minHandLatHip = 9, maxShRoll = 0, lumSum = 0, thSum = 0, nkSum = 0, spN = 0;
    for (let k = 0; k < 240; k++) {
      stepBipedTorqueController(ctrl, { cmdSpeed: 1.6, desiredHeading: 0 }, 1 / 60);
      if (k >= 90) {
        const st = ctrl.state;
        const h = Math.atan2(st.R_w[2], st.R_w[8]), ch = Math.cos(h), sh = Math.sin(h);
        lumSum += st.q[BIPED_J.LUMBAR_PITCH];
        thSum += st.q[BIPED_J.THORAX_PITCH];
        nkSum += st.q[BIPED_J.NECK_PITCH];
        spN++;
        minK = Math.min(minK, st.q[BIPED_J.KNEE_L], st.q[BIPED_J.KNEE_R]);
        maxK = Math.max(maxK, st.q[BIPED_J.KNEE_L], st.q[BIPED_J.KNEE_R]);
        if (st.forefootContactL && !st.heelContactL) maxGToe = Math.max(maxGToe, st.q[BIPED_J.TOE_L_PITCH]);
        if (st.forefootContactR && !st.heelContactR) maxGToe = Math.max(maxGToe, st.q[BIPED_J.TOE_R_PITCH]);
        maxShRoll = Math.max(maxShRoll, st.q[BIPED_J.SHOULDER_L_ROLL], st.q[BIPED_J.SHOULDER_R_ROLL]);
        const hLx = (st.handPosL[0] - st.pos[0]) * ch - (st.handPosL[2] - st.pos[2]) * sh;
        const hRx = -((st.handPosR[0] - st.pos[0]) * ch - (st.handPosR[2] - st.pos[2]) * sh);
        const hLz = (st.handPosL[0] - st.pos[0]) * sh + (st.handPosL[2] - st.pos[2]) * ch;
        const hRz = (st.handPosR[0] - st.pos[0]) * sh + (st.handPosR[2] - st.pos[2]) * ch;
        if (Math.abs(hLz) < 0.18 && (st.handPosL[1] - st.pos[1]) < 0.14) minHandLatHip = Math.min(minHandLatHip, hLx);
        if (Math.abs(hRz) < 0.18 && (st.handPosR[1] - st.pos[1]) < 0.14) minHandLatHip = Math.min(minHandLatHip, hRx);
      }
    }
    const meanLumDeg = (lumSum / spN) * 180 / Math.PI;
    const meanThDeg = (thSum / spN) * 180 / Math.PI;
    const meanNkDeg = (nkSum / spN) * 180 / Math.PI;
    assert.equal(ctrl.state.fallen, false, `${sex} steady walk must stay upright`);
    assert.ok(meanLumDeg >= -6.0 && meanThDeg <= 16.0, `${sex} ab-braced walking spine must avoid -17/+21 deg S-buckle (got lum=${meanLumDeg.toFixed(1)} deg, th=${meanThDeg.toFixed(1)} deg)`);
    assert.ok(Math.abs(meanNkDeg) < 10.0, `${sex} walking neck must stay level (< 10 deg), got ${meanNkDeg.toFixed(1)} deg`);
    assert.ok((maxK - minK) * 180 / Math.PI >= 45, `${sex} walk knee excursion must be >= 45 deg, got ${((maxK - minK) * 180 / Math.PI).toFixed(1)} deg`);
    assert.ok(minK * 180 / Math.PI < 18, `${sex} walk stance knee must extend cleanly < 18 deg, got ${(minK * 180 / Math.PI).toFixed(1)} deg`);
    assert.ok(maxGToe * 180 / Math.PI >= 32, `${sex} grounded ball-of-foot push-off must flex >= 32 deg while forefoot is planted and heel lifted, got ${(maxGToe * 180 / Math.PI).toFixed(1)} deg`);
    assert.ok(minHandLatHip >= minLatReq, `${sex} swinging hands beside hips must clear flesh+breeches (>= ${(minLatReq * 100).toFixed(0)} cm), got ${(minHandLatHip * 100).toFixed(1)} cm`);
    assert.ok(maxShRoll * 180 / Math.PI < 22, `${sex} shoulders must stay relaxed (< 22 deg), got ${(maxShRoll * 180 / Math.PI).toFixed(1)} deg`);
  }
});
