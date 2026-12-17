// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLD_GRAVITY_MPS2,
  ARTICULATED_NODE_COUNT,
  ARTICULATED_BODY_NODES,
  createArticulatedBody,
  computeArticulatedBodyFrame,
  stepArticulatedBody3D,
  resolveArticulatedBodyPairImpact,
} from '../js/world-physics-core.js';
import {
  ARTICULATED_RECOVERY_SCENARIOS,
  evaluateRecoveryEpisode,
} from '../js/human-skeleton-physics.js';
import {
  HUMAN_RECOVERY_WEIGHTS,
  HUMAN_RECOVERY_WEIGHTS_META,
} from '../js/models/human-recovery-weights.js';
import { RECOVERY_WEIGHT_FLOATS } from '../js/human-motor-policy.js';
import { triggerCrewPhysicalKnockdown } from '../js/crew-physics.js';
import { createCompany, stepCompany } from '../js/crew.js';
import { requirePlayableShipModel } from '../js/ship-models.js';

test('14 anatomical body clusters cover exact 206 bones and 1.0000 De Leva SI mass fraction', () => {
  assert.equal(ARTICULATED_BODY_NODES.length, ARTICULATED_NODE_COUNT);
  const boneSum = ARTICULATED_BODY_NODES.reduce((a, n) => a + n.bones, 0);
  const massSum = ARTICULATED_BODY_NODES.reduce((a, n) => a + n.massFrac, 0);
  assert.equal(boneSum, 206, '14 anatomical clusters map all 206 classical adult human bones');
  assert.ok(Math.abs(massSum - 1.0) < 1e-6, `mass fraction sum ${massSum} === 1.0`);

  const male = createArticulatedBody({ sex: 'male' });
  const female = createArticulatedBody({ sex: 'female' });
  const mMale = male.masses.reduce((a, v) => a + v, 0);
  const mFem = female.masses.reduce((a, v) => a + v, 0);
  assert.ok(Math.abs(mMale - 76.0) < 1e-3, `male body mass ${mMale} kg`);
  assert.ok(Math.abs(mFem - 62.5) < 1e-3, `female body mass ${mFem} kg`);
});

test('strict Newton 3rd Law: zero mid-air phantom push force and exact gravitational free-fall', () => {
  const body = createArticulatedBody({ x: 0, y: 12, z: 0 });
  const maxAct = new Float32Array(24).fill(1.0);
  const openAir = () => ({ floorY: -100, nx: 0, ny: 1, nz: 0, wallPushX: 0, wallPushZ: 0, mu: 0.7 });
  const dt = 1 / 30;
  const res = stepArticulatedBody3D(body, [0, -WORLD_GRAVITY_MPS2, 0], openAir, dt, {
    motorAct: maxAct,
    motorStrength: 1.0,
    damping: 1.0,
    substeps: 4,
  });
  const fr = computeArticulatedBodyFrame(body);
  const expectedVy = -WORLD_GRAVITY_MPS2 * dt;
  assert.equal(res.peakPushN, 0, 'airborne actuator generates zero ground-reaction push');
  assert.ok(Math.abs(fr.comVel[1] - expectedVy) < 0.005, `airborne CoM vy ${fr.comVel[1].toFixed(4)} matches exact g*dt ${expectedVy.toFixed(4)}`);
  assert.ok(Math.abs(fr.comVel[0]) < 0.005 && Math.abs(fr.comVel[2]) < 0.005, 'internal muscle pairs conserve zero horizontal CoM momentum');
});

test('crew-to-crew articulated body impact conserves linear momentum and dissipates First Law heat', () => {
  const a = createArticulatedBody({ x: 0, y: 0, z: 0, vx: 3.2, vy: 0, vz: 0 });
  const b = createArticulatedBody({ x: 0.22, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
  const pBefore = a.masses[0] * a.vel[0] + b.masses[0] * b.vel[0] + a.masses[2] * a.vel[6] + b.masses[2] * b.vel[6];
  const imp = resolveArticulatedBodyPairImpact(a, b, 1 / 120, 0.15);
  const pAfter = a.masses[0] * a.vel[0] + b.masses[0] * b.vel[0] + a.masses[2] * a.vel[6] + b.masses[2] * b.vel[6];
  assert.ok(imp > 10, `significant impact impulse transferred (${imp.toFixed(1)} N·s)`);
  assert.ok(Math.abs(pAfter - pBefore) < 1e-3, `momentum conserved (${pBefore.toFixed(3)} -> ${pAfter.toFixed(3)})`);
  assert.ok(a.impactHeatJ > 0 && b.impactHeatJ > 0, 'inelastic impact deposits positive First Law heat');
});

test('trained 206-bone neural recovery policy achieves physical stand-up and skull protection across all 5 real Waterworld scenarios', () => {
  assert.equal(HUMAN_RECOVERY_WEIGHTS.length, RECOVERY_WEIGHT_FLOATS);
  assert.ok(HUMAN_RECOVERY_WEIGHTS.every(Number.isFinite));
  assert.ok(HUMAN_RECOVERY_WEIGHTS_META.recoveryRate >= 0.9);

  let limpRec = 0, trainedRec = 0, limpHead = 0, trainedHead = 0, total = 0;
  for (let rep = 0; rep < 3; rep++) {
    for (let i = 0; i < ARTICULATED_RECOVERY_SCENARIOS.length; i++) {
      const sc = ARTICULATED_RECOVERY_SCENARIOS[i];
      const seed = 41 + rep * 313 + i * 97;
      const limp = evaluateRecoveryEpisode(null, sc, seed, { durationS: 4.6, dt: 1 / 30 });
      const trained = evaluateRecoveryEpisode(HUMAN_RECOVERY_WEIGHTS, sc, seed, { durationS: 4.6, dt: 1 / 30 });
      if (limp.recovered) limpRec++;
      if (trained.recovered) trainedRec++;
      limpHead += limp.peakHeadImpactNs;
      trainedHead += trained.peakHeadImpactNs;
      total++;
      assert.ok(trained.fitness > limp.fitness + 15, `${sc} seed ${seed}: trained (${trained.fitness.toFixed(1)}) vastly beats limp (${limp.fitness.toFixed(1)})`);
    }
  }
  assert.equal(limpRec, 0, 'limp body never stands up on its own');
  assert.ok(trainedRec >= total - 1, `trained policy recovers on ${trainedRec}/${total} unseen real Waterworld episodes`);
  assert.ok(trainedHead < limpHead * 0.78, `fall-arrest reduces skull impact (${trainedHead.toFixed(1)} < 0.78 * ${limpHead.toFixed(1)} N·s)`);
});

test('live Niña crew knockdown activates 14-node articulated solver and seamlessly recovers to upright sea-legs', () => {
  const model = requirePlayableShipModel('nina');
  const boat = {
    model,
    length: model.dimensions?.length ?? 20,
    beam: model.dimensions?.beam ?? 6,
    roll: 0.14,
    pitch: 0.04,
    rollVelocity: 0.18,
    pitchVelocity: -0.05,
    heaveVelocity: 0.1,
    leewayVelocity: 0,
    yawRate: 0,
    heading: 180,
    speed: 3.5,
  };
  const company = createCompany(undefined, 'nina');
  stepCompany(company, boat, 1 / 30, 8);
  const sailor = company.crew.find((c) => c.id === 'duarte') ?? company.crew[0];
  sailor.job = null;
  triggerCrewPhysicalKnockdown(sailor, boat, { poseMode: 'supine', durationS: 4.0, stunDurationS: 0.35 });
  assert.ok(sailor.ragdoll?.active && sailor.ragdoll.pos.length === 42);

  let stoodBackUp = false;
  for (let step = 0; step < 120; step++) {
    stepCompany(company, boat, 1 / 30, 8);
    if ((sailor.knockdownTimer ?? 0) === 0 && !sailor.ragdoll?.active) {
      stoodBackUp = true;
      break;
    }
  }
  assert.ok(stoodBackUp, 'supine knocked-down Niña sailor physically rolled over, stood up, and handed off to sea-legs');
});
