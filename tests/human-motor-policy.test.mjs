// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WORLD_GRAVITY_MPS2,
  DECK_FRICTION_WET,
  resolveRigidImpact3D,
  computeAcousticBlastImpulse,
  computeShipInertialAcceleration,
  createVerletRope3D,
  stepVerletRope3D,
  solveCompliantFootContact3D,
} from '../js/world-physics-core.js';
import {
  MOTOR_OBS_DIM,
  MOTOR_ACT_DIM,
  MOTOR_WEIGHT_FLOATS,
  packMotorObservations,
  evaluateHumanMotorPolicy,
  encodeMotorWeightsBase64,
  decodeMotorWeightsBase64,
} from '../js/human-motor-policy.js';
import { HUMAN_MOTOR_WEIGHTS, HUMAN_MOTOR_POLICY_META } from '../js/models/human-motor-weights.js';
import {
  buildOsteology206Model,
  createWaterworldShipEnv,
  stepWaterworldShipEnv,
  createHuman206State,
  stepHuman206Dynamics,
  evaluateSkeleton206FK,
} from '../js/human-skeleton-physics.js';
import { crewSolveWGSL } from '../js/wgsl/crew-solve.js';
import { humanSkeleton206StandWGSL } from '../js/wgsl/human-skeleton-206.js';
import { createCompany, stepCompany } from '../js/crew.js';
import { getShipModel } from '../js/ship-models.js';
import { sailingState } from '../js/sailing.js';
import { requestYardTransfer } from '../js/lateen.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/skeleton-continuum/manifest.json'), 'utf8'));

test('world-physics-core enforces exact 3D momentum & First Law energy conservation (pixel-chemist Core v2)', () => {
  const a = { x: 0, y: 0, z: 0, vx: 2.4, vy: -0.3, vz: 0.8, massKg: 76, restitution: 0.25 };
  const b = { x: 0.5, y: 0, z: 0, vx: -1.1, vy: 0.2, vz: -0.4, massKg: 64, restitution: 0.25 };
  const px0 = a.massKg * a.vx + b.massKg * b.vx;
  const py0 = a.massKg * a.vy + b.massKg * b.vy;
  const pz0 = a.massKg * a.vz + b.massKg * b.vz;
  const ke0 = 0.5 * a.massKg * (a.vx ** 2 + a.vy ** 2 + a.vz ** 2) + 0.5 * b.massKg * (b.vx ** 2 + b.vy ** 2 + b.vz ** 2);

  const res = resolveRigidImpact3D(a, b, [1, 0, 0]);
  assert.ok(res.impulseNs > 0, 'approaching bodies must exchange positive impulse');

  const px1 = a.massKg * a.vx + b.massKg * b.vx;
  const py1 = a.massKg * a.vy + b.massKg * b.vy;
  const pz1 = a.massKg * a.vz + b.massKg * b.vz;
  const ke1 = 0.5 * a.massKg * (a.vx ** 2 + a.vy ** 2 + a.vz ** 2) + 0.5 * b.massKg * (b.vx ** 2 + b.vy ** 2 + b.vz ** 2);

  assert.ok(Math.abs(px1 - px0) < 1e-10, 'X momentum conserved');
  assert.ok(Math.abs(py1 - py0) < 1e-10, 'Y momentum conserved');
  assert.ok(Math.abs(pz1 - pz0) < 1e-10, 'Z momentum conserved');
  assert.ok(Math.abs((ke1 + res.heatDepositedJ) - ke0) < 1e-10, 'First Law KE_before === KE_after + heatDepositedJ');

  // Acoustic cannon blast impulse pushes strictly away from muzzle and falls off with distance
  const nearBlast = computeAcousticBlastImpulse([0, 1, 0], [2, 1, 0], 2.0, 0.55);
  const farBlast = computeAcousticBlastImpulse([0, 1, 0], [6, 1, 0], 2.0, 0.55);
  assert.ok(nearBlast.impulse[0] > farBlast.impulse[0] && farBlast.impulse[0] > 0);

  // 3D Verlet rope reaction force pulls toward rigging anchor
  const rope = createVerletRope3D([0, 4.0, 0], [0, 1.2, 0.4], 7, 2.8, 0.22);
  const handF = stepVerletRope3D(rope, [0, 4.0, 0], [0, 1.0, 0.7], [0, -WORLD_GRAVITY_MPS2, 0], 140, 1 / 120);
  assert.ok(handF[1] > 40 && rope.tensionN >= 80, 'Verlet halyard pulls upward/toward block on gripped hand');

  // Compliant boot contact obeys Coulomb friction cone |F_t| <= mu * F_n
  const fc = solveCompliantFootContact3D([0, -0.015, 0], [2.5, -0.1, 0], 0, [0, 1, 0], DECK_FRICTION_WET, 76, 4);
  assert.ok(fc.inContact && fc.fn > 0 && fc.slipping);
  const ft = Math.hypot(fc.fx, fc.fz);
  assert.ok(ft <= DECK_FRICTION_WET * fc.fn + 1e-6, 'tangential friction stays inside Coulomb cone');
});

test('206-bone osteology multibody model matches BodyParts3D manifest and fast-vs-full CoM parity', () => {
  for (const [sex, expectedMass] of [['male', 76.0], ['female', 62.5]]) {
    const model = buildOsteology206Model({ sex, manifestRig: MANIFEST.rig });
    assert.equal(model.boneCount, 202);
    const totalM = model.bones.reduce((s, b) => s + b.massKg, 0);
    assert.ok(Math.abs(totalM - expectedMass) < 1e-9, `${sex} bone mass sum exact`);

    const st = createHuman206State(model, { boat: null });
    st.comX = 0.04; st.comDropY = 0.06; st.trunkPitch = 0.14; st.trunkRoll = -0.18;
    st.q[6] = 0.12; st.q[10] = -0.09; st.q[41] = 0.04;
    const fkFast = evaluateSkeleton206FK(model, st, { computeAllBones: false });
    const fkFull = evaluateSkeleton206FK(model, st, { computeAllBones: true });
    assert.equal(fkFull.boneCenters.length, 202 * 3);
    const err = Math.hypot(fkFast.com[0] - fkFull.com[0], fkFast.com[1] - fkFull.com[1], fkFast.com[2] - fkFull.com[2]);
    assert.ok(err < 1e-12, `fast segment-lump vs 202-bone CoM error ${err}`);
  }
});

test('trained 206-bone neural motor policy keeps sailor upright on real Niña storm waves and hauls lateen halyards', () => {
  assert.equal(HUMAN_MOTOR_WEIGHTS.length, MOTOR_WEIGHT_FLOATS);
  for (let i = 0; i < HUMAN_MOTOR_WEIGHTS.length; i++) {
    assert.ok(Number.isFinite(HUMAN_MOTOR_WEIGHTS[i]), `weight[${i}] must be finite`);
  }
  assert.ok(HUMAN_MOTOR_POLICY_META.uprightRate >= 0.95, `expected trained uprightRate >= 95%, got ${HUMAN_MOTOR_POLICY_META.uprightRate}`);
  assert.ok(HUMAN_MOTOR_POLICY_META.trainedFitness > HUMAN_MOTOR_POLICY_META.baselineFitness + 15, `expected strong RL gain (${HUMAN_MOTOR_POLICY_META.baselineFitness} -> ${HUMAN_MOTOR_POLICY_META.trainedFitness})`);
  assert.ok(HUMAN_MOTOR_POLICY_META.meanComMargin < 0.08, `expected tight 206-bone CoM margin, got ${HUMAN_MOTOR_POLICY_META.meanComMargin}`);
  assert.ok(HUMAN_MOTOR_POLICY_META.haulWorkJ > 60, `expected real lateen Verlet rope haul work > 60J, got ${HUMAN_MOTOR_POLICY_META.haulWorkJ}`);

  // Codec round-trip accuracy
  const b64 = encodeMotorWeightsBase64(HUMAN_MOTOR_WEIGHTS);
  const dec = decodeMotorWeightsBase64(b64);
  let maxErr = 0;
  for (let i = 0; i < MOTOR_WEIGHT_FLOATS; i++) maxErr = Math.max(maxErr, Math.abs(dec[i] - HUMAN_MOTOR_WEIGHTS[i]));
  assert.ok(maxErr < 5e-4, `base64 int16 round-trip error ${maxErr}`);

  // Live storm gale verification on Waterworld's ACTUAL Niña + waves + wet deck:
  // untrained zero policy falls, trained neural policy stays upright!
  const model = buildOsteology206Model({ sex: 'male', manifestRig: MANIFEST.rig });
  const envTrained = createWaterworldShipEnv({ windSpeed: 22, windDir: 110, swellHs: 2.8, swellPeriod: 5.1, heading: 200, seed: 42 });
  const envZero = createWaterworldShipEnv({ windSpeed: 22, windDir: 110, swellHs: 2.8, swellPeriod: 5.1, heading: 200, seed: 42 });
  const stTrained = createHuman206State(model, { boat: envTrained.boat, wetDeck: true });
  const stZero = createHuman206State(model, { boat: envZero.boat, wetDeck: true });
  const zeroW = new Float32Array(MOTOR_WEIGHT_FLOATS);
  for (let i = 0; i < 360; i++) {
    stepWaterworldShipEnv(envTrained, 1 / 60);
    stepWaterworldShipEnv(envZero, 1 / 60);
    stepHuman206Dynamics(model, stTrained, { boat: envTrained.boat, weights: HUMAN_MOTOR_WEIGHTS, dt: 1 / 60, sailForceN: envTrained.lastSailForceN });
    stepHuman206Dynamics(model, stZero, { boat: envZero.boat, weights: zeroW, dt: 1 / 60, sailForceN: envZero.lastSailForceN });
  }
  assert.equal(stTrained.fallen, false, 'trained 206-bone neural policy must stay upright on rolling wet Niña storm deck');
  assert.equal(stZero.fallen, true, 'untrained zero-weight humanoid should topple under the same storm waves');

  // Verify biomechanically valid counter-lean, hauling grip & avoidance turn responses
  const actRollL = evaluateHumanMotorPolicy(packMotorObservations({ gLocalX: 0.42, gLocalY: 0.92, rollRateLoc: 0.6 }), HUMAN_MOTOR_WEIGHTS);
  const actRollR = evaluateHumanMotorPolicy(packMotorObservations({ gLocalX: -0.42, gLocalY: 0.92, rollRateLoc: -0.6 }), HUMAN_MOTOR_WEIGHTS);
  const spineRollL = actRollL[4] + actRollL[7] + actRollL[10] + actRollL[13];
  const spineRollR = actRollR[4] + actRollR[7] + actRollR[10] + actRollR[13];
  assert.ok(spineRollL > 0.25 && spineRollR < -0.25, `expected symmetric uphill spine counter-lean, got L=${spineRollL.toFixed(3)} R=${spineRollR.toFixed(3)}`);

  const actHaul = evaluateHumanMotorPolicy(packMotorObservations({ isHauling: 1, ropePullN: 180, ropeElevM: 0.14, ropeCycleSin: 0.8, exertion: 0.85 }), HUMAN_MOTOR_WEIGHTS);
  assert.ok(actHaul[1] < -0.03, `expected hauling knee crouch pelvisShiftY < -0.03, got ${actHaul[1]}`);
  assert.ok(actHaul[3] + actHaul[6] + actHaul[9] < -0.15, 'expected backward spine counter-lean against Verlet halyard tension');
  assert.ok(actHaul[39] > 0.22 && actHaul[40] > 0.22, `expected strong finger grasp around hemp rope, got L=${actHaul[39]} R=${actHaul[40]}`);
});

test('WebGPU crewSolveWGSL and humanSkeleton206StandWGSL satisfy TBDR limits and embed neural motor policy', () => {
  const solveSrc = crewSolveWGSL({ brokenAngle: 0.68, crushedScale: [1.1, 0.45, 1.1] });
  const solveStorage = solveSrc.match(/var<storage,/g) || [];
  assert.ok(solveStorage.length <= 8, `crewSolveWGSL uses ${solveStorage.length} storage buffers (must be <= 8)`);
  assert.match(solveSrc, /fn evalHumanMotorPolicy/, 'crewSolveWGSL must execute trained MLP directly on GPU');
  assert.match(solveSrc, /fn motorPolicy/, 'crewSolveWGSL must dispatch CREW_SOLVE_OP.motorPolicy');
  assert.match(solveSrc, /var<storage, read> motorWeights: array<f32>/, 'motor weights must be bound as read-only storage buffer');

  const skelSrc = humanSkeleton206StandWGSL();
  const skelStorage = skelSrc.match(/var<storage,/g) || [];
  assert.ok(skelStorage.length <= 8, `humanSkeleton206StandWGSL uses ${skelStorage.length} storage buffers (must be <= 8)`);
  assert.match(skelSrc, /wgGrip/, '206-bone skeleton stand must couple 28 finger phalanges to live GPU-solved neural grip');
});

test('Niña lateen yard transfer engages full hauling watch (primary hands + fore/main assistants)', () => {
  const boat = {
    modelId: 'nina',
    ...getShipModel('nina').runtime,
    enabled: true,
    heading: 210,
    x: 0,
    z: 0,
    heave: 0,
    roll: 0,
    rollVelocity: 0,
    pitch: 0,
    pitchVelocity: 0,
    rudder: 0,
    sailFore: 1,
    sailMain: 1,
    sailMizzen: 1,
  };
  const s = sailingState(boat);
  s.apparentAngle = 95 * Math.PI / 180;
  s.apparentSpeed = 8.0;
  s.tack = 1;
  for (const p of s.rig) p.side = 1; // wrong side -> yardTransferAvailable === true
  assert.equal(requestYardTransfer(s), true);

  const company = createCompany(undefined, 'nina');
  stepCompany(company, boat, 0, 8);
  for (let i = 0; i < 60; i++) stepCompany(company, boat, 1 / 30, 8);

  const haulers = company.crew.filter((c) => c.job?.kind === 'haul').map((c) => c.id);
  assert.ok(haulers.length >= 4, `expected >= 4 watch hands hauling during lateen yard transfer, got [${haulers.join(', ')}]`);
  assert.ok(haulers.includes('duarte') && haulers.includes('joao') && haulers.includes('beatriz'), `expected fore/main haulers + assistants, got [${haulers.join(', ')}]`);
});
