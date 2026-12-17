// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CMD_OBS_DIM,
  CMD_GOAL_DIM,
  CMD_ACT_DIM,
  CMD_WEIGHT_FLOATS,
  HUMAN_COMMAND_NAMES,
  parseHumanCommand,
  compileHumanCommand,
  packCommandObservations,
  evaluateHumanCommandPolicy,
} from '../js/human-command-policy.js';
import {
  HUMAN_COMMAND_WEIGHTS,
  HUMAN_COMMAND_WEIGHTS_META,
} from '../js/models/human-command-weights.js';
import {
  COMMAND_GYM_SCENARIOS,
  evaluateCommandEpisode,
} from '../js/human-skeleton-physics.js';
import { crewSolveWGSL, CREW_SOLVE_OP } from '../js/wgsl/crew-solve.js';
import { issueCrewCommand, clearCrewCommand, applyCrewRealism, stepCrewPhysicsState } from '../js/crew-physics.js';
import { createCompany, stepCompany } from '../js/crew.js';
import { requirePlayableShipModel } from '../js/ship-models.js';
import { readGLB, createSkinAnimator } from '../js/gltf.js';
import fs from 'node:fs';
import path from 'node:path';

test('command parser & compiler map natural language, emote keys, and custom 3D spatial goals cleanly', () => {
  assert.ok(HUMAN_COMMAND_NAMES.includes('dance_jig'));
  assert.ok(HUMAN_COMMAND_NAMES.includes('chop_wood'));
  assert.ok(HUMAN_COMMAND_NAMES.includes('carry_barrel'));

  assert.equal(parseHumanCommand('dance a hornpipe jig')?.id, 'dance_jig');
  assert.equal(parseHumanCommand('chop the timber with an axe')?.id, 'chop_wood');
  assert.equal(parseHumanCommand('carry that heavy barrel')?.id, 'carry_barrel');
  assert.equal(parseHumanCommand('give them a salute')?.id, 'salute');

  const custom = parseHumanCommand({ handL: [0.35, 1.72, 0.30], handR: [-0.20, 1.45, 0.55], torsoPitch: 0.30, toolMassKg: 4.5 });
  assert.equal(custom.id, 'custom');
  assert.equal(custom.toolMassKg, 4.5);
  const compiled = compileHumanCommand(custom, 0.5);
  assert.equal(compiled.goalVec.length, CMD_GOAL_DIM);
  assert.ok(compiled.goalVec.every(Number.isFinite));
});

test('trained 206-bone command policy outperforms zero baseline across all 8 physical scenarios including zero-shot 3D reach', () => {
  assert.equal(HUMAN_COMMAND_WEIGHTS.length, CMD_WEIGHT_FLOATS);
  assert.ok(HUMAN_COMMAND_WEIGHTS.every(Number.isFinite));
  assert.ok(HUMAN_COMMAND_WEIGHTS_META.uprightRate >= 0.95);

  let zeroHand = 0, trainedHand = 0, zeroTorso = 0, trainedTorso = 0, upCount = 0;
  for (let i = 0; i < COMMAND_GYM_SCENARIOS.length; i++) {
    const sc = COMMAND_GYM_SCENARIOS[i];
    const seed = 73 + i * 101;
    const z = evaluateCommandEpisode(null, sc, seed, { durationS: 3.0, dt: 1 / 30 });
    const t = evaluateCommandEpisode(HUMAN_COMMAND_WEIGHTS, sc, seed, { durationS: 3.0, dt: 1 / 30 });
    zeroHand += z.meanHandErrM;
    trainedHand += t.meanHandErrM;
    zeroTorso += z.meanTorsoErrDeg;
    trainedTorso += t.meanTorsoErrDeg;
    if (t.upright) upCount++;
    assert.ok(t.fitness > z.fitness + 2.5, `${sc}: trained (${t.fitness.toFixed(2)}) > zero (${z.fitness.toFixed(2)})`);
    assert.ok(t.meanHandErrM < z.meanHandErrM * 0.60, `${sc}: hand error ${(t.meanHandErrM * 100).toFixed(1)}cm < 60% of ${(z.meanHandErrM * 100).toFixed(1)}cm`);
  }
  assert.equal(upCount, COMMAND_GYM_SCENARIOS.length, 'stays 100% upright across all 8 rolling wave, hill, barrel, dance & tool scenarios');
  assert.ok(trainedHand < zeroHand * 0.40, `overall 3D hand tracking ${(trainedHand / 8 * 100).toFixed(1)}cm vastly beats baseline ${(zeroHand / 8 * 100).toFixed(1)}cm`);
  assert.ok(trainedTorso < zeroTorso * 0.65, `torso tracking ${trainedTorso.toFixed(1)}deg beats baseline ${zeroTorso.toFixed(1)}deg`);
});

test('crewSolveWGSL embeds evalHumanCommandPolicy and CREW_SOLVE_OP.commandPolicy within TBDR storage buffer budget', () => {
  const src = crewSolveWGSL({ brokenAngle: 0.75, crushedScale: [1.1, 0.5, 1.1] });
  const storageBindings = src.match(/var<storage\b/g) ?? [];
  assert.ok(storageBindings.length <= 8, `storage buffers (${storageBindings.length}) <= 8 TBDR limit`);
  assert.ok(src.includes('fn evalHumanCommandPolicy('), 'WGSL embeds evalHumanCommandPolicy');
  assert.ok(src.includes('fn commandPolicy(k: u32)'), 'WGSL embeds commandPolicy op');
  assert.ok(src.includes(`case ${CREW_SOLVE_OP.commandPolicy}u`), 'WGSL dispatch switch handles CREW_SOLVE_OP.commandPolicy');
});

test('live Niña crew execute physical commands (dance_jig, bow, wave, chop_wood, custom 3D reach) cleanly on skeleton & recorder', async () => {
  const model = requirePlayableShipModel('nina');
  const boat = {
    model,
    length: model.dimensions?.length ?? 20,
    beam: model.dimensions?.beam ?? 6,
    roll: 0.16,
    pitch: 0.04,
    rollVelocity: 0.22,
    pitchVelocity: -0.05,
    heaveVelocity: 0.08,
    leewayVelocity: 0,
    yawRate: 0,
    heading: 195,
    speed: 3.8,
  };
  const company = createCompany(undefined, 'nina');
  stepCompany(company, boat, 1 / 30, 8);

  const glbBytes = fs.readFileSync(path.resolve('assets/crew/sailor.glb'));
  const glb = readGLB(glbBytes);
  const animator = createSkinAnimator(glb);

  const sailor = company.crew.find((c) => c.id === 'duarte') ?? company.crew[0];
  sailor.job = null;

  for (const cmd of ['dance_jig', 'bow', 'wave', 'chop_wood', 'carry_barrel', { handL: [0.32, 1.65, 0.30], handR: [-0.22, 1.55, 0.42], torsoPitch: 0.20 }]) {
    issueCrewCommand(sailor, cmd, { loop: true });
    for (let k = 0; k < 15; k++) stepCrewPhysicsState(sailor, boat, 1 / 30, company);
    assert.ok(sailor.phys?.cmdObs?.length === CMD_OBS_DIM && sailor.phys.cmdObs.every(Number.isFinite));

    // Verify GPU recorder emits CREW_SOLVE_OP.commandPolicy (47 floats including opcode -> 6 Op entries!)
    const ops = [];
    const rec = {
      record: true,
      names: animator.names,
      nodeIndex: (n) => animator.nodeIndex(n),
      feet: [[0.14, 0, 0], [-0.14, 0, 0]],
      put(op, ...vals) { ops.push({ op, vals }); },
      blend() {},
    };
    applyCrewRealism(rec, sailor, boat, 1 / 30, false);
    const cmdOp = ops.find((o) => o.op === CREW_SOLVE_OP.commandPolicy);
    assert.ok(cmdOp, `GPU recorder emits CREW_SOLVE_OP.commandPolicy for ${typeof cmd === 'string' ? cmd : 'custom'}`);
    assert.equal(cmdOp.vals.length, 47, 'commandPolicy packs 47 floats (+1 opcode = 48 floats = 6 exact Op entries)');

    // Verify exact JS skeleton pose evaluation produces finite non-degenerate matrices
    animator.sample('Idle', 0);
    applyCrewRealism(animator, sailor, boat, 1 / 30);
    assert.ok(animator.palette.every(Number.isFinite), 'JS commandPolicy skinning palette is finite');
  }
  clearCrewCommand(sailor);
  assert.equal(sailor.activeCommand, null);
});
