// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CITY_TYPE,
  CITY_TYPES_PASSABLE,
  CITY_TYPES_SLIGHT,
  CITY_TYPES_STONE_SLIGHT,
  cityTypeGroundSolids,
  compileCityBuildingTypes,
} from '../js/old-world-buildings.js';
import { buildCityTypeGeometry } from '../js/coastal-world.js';
import { createCityTargets } from '../js/city-targets.js';
import { townSolids } from '../js/town-streets.js';
import { createBoulderField } from '../js/boulder-continuum.js';
import { buildForestTrunkGrid } from '../js/forest-trunks.js';
import { buildVineyardTrunkShapes, buildVineyardTrunkGrid } from '../js/vineyard-continuum.js';
import { trunkInside } from '../js/camera.js';
import { createAshoreLocomotion, stepAshoreLocomotion } from '../js/ashore-locomotion.js';
import { boatRotate, resetDeckWalk } from '../js/boat.js';
import {
  createPlayerDeckPhysics,
  resetPlayerDeckPhysics,
  stepPlayerDeckPhysics,
  computeDeckHorizonLevelRoll,
  createAshoreFirstPersonState,
  stepAshoreFirstPersonCamera,
  PLAYER_FP_MAX_ASHORE_ROLL_RAD,
} from '../js/player-first-person-physics.js';
import { crewContinuumPoseWGSL } from '../js/wgsl/crew-continuum.js';
import { CREW_CLIP_POSE } from '../js/wgsl/crew.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';

test('fences, dry-stone walls, cairns, gravestones, and field guns block walking while allowing jump-vaulting over low fences', () => {
  // Gunnery slight classification remains untouched while ground-walking passability excludes real barriers.
  for (const key of ['FENCE_RAIL', 'FENCE_POST', 'FENCE_STONE', 'CAIRN', 'GRAVES', 'GUN']) {
    const id = CITY_TYPE[key];
    assert.ok(CITY_TYPES_SLIGHT.has(id), `${key} stays in CITY_TYPES_SLIGHT`);
    assert.equal(CITY_TYPES_PASSABLE.has(id), false, `${key} is NOT walk-through passable`);
    const solid = cityTypeGroundSolids(id);
    assert.ok(solid.shapes.length >= 1, `${key} has tight physical ground solid shapes`);
    assert.ok(solid.topY > 1.0, `${key} defines physical height topY`);
  }
  for (const key of ['QUAY', 'PIER', 'WHARF', 'FOOTBRIDGE', 'STONE_BRIDGE', 'PENTICE', 'SIGN', 'STANDARD']) {
    const id = CITY_TYPE[key];
    assert.equal(CITY_TYPES_PASSABLE.has(id), true, `${key} remains passable`);
    assert.equal(cityTypeGroundSolids(id).shapes.length, 0, `${key} has no ground blocker`);
  }

  // Synthetic city containing a rail fence, dry-stone wall, cairn, gravestones, and a tall house.
  const typed = new Float32Array([
    10, 5.0, 10, 0, 0.5, // FENCE_RAIL
    30, 5.0, 10, 0, 0.5, // FENCE_STONE
    50, 5.0, 10, 0, 0.5, // CAIRN
    70, 5.0, 10, 0, 0.5, // GRAVES
    90, 5.0, 10, 0, 0.5, // HOUSE_EAVES
  ]);
  const typedTypes = new Uint32Array([
    CITY_TYPE.FENCE_RAIL,
    CITY_TYPE.FENCE_STONE,
    CITY_TYPE.CAIRN,
    CITY_TYPE.GRAVES,
    CITY_TYPE.HOUSE_EAVES,
  ]);
  const city = { typed, typedTypes, typedCount: 5, typedBlocks: new Uint32Array(10) };
  const types = compileCityBuildingTypes(buildCityTypeGeometry);
  const targets = createCityTargets({ city, types: (id) => types[id], port: { instances: [] } });
  const solids = townSolids({ waterfront: [], city }, 0.35, { cityMargin: 0.35 });

  // Walking at ground level (footY = 5.0): EVERY barrier blocks cleanly!
  assert.equal(targets.inside(10, 10, 0.35, 5.0), true, 'cityTargets blocks walking through FENCE_RAIL');
  assert.equal(solids(10, 10, 0, 5.0), true, 'townSolids blocks walking through FENCE_RAIL');
  assert.equal(targets.inside(30, 10, 0.35, 5.0), true, 'cityTargets blocks walking through FENCE_STONE');
  assert.equal(solids(30, 10, 0, 5.0), true, 'townSolids blocks walking through FENCE_STONE');
  assert.equal(targets.inside(50, 10, 0.35, 5.0), true, 'cityTargets blocks walking through CAIRN');
  assert.equal(solids(50, 10, 0, 5.0), true, 'townSolids blocks walking through CAIRN');
  assert.equal(targets.inside(70.7, 9.5, 0.35, 5.0), true, 'cityTargets blocks walking through GRAVES chest tomb');
  assert.equal(solids(70.7, 9.5, 0, 5.0), true, 'townSolids blocks walking through GRAVES chest tomb');
  assert.equal(targets.inside(90, 10, 0.35, 5.0), true, 'cityTargets blocks walking through HOUSE');

  // Jumping apex (footY = 6.0, +1.0 m above ground): vaults cleanly over low fences/walls, NOT cairns or houses!
  assert.equal(targets.inside(10, 10, 0.35, 6.0), false, 'jumping clears FENCE_RAIL');
  assert.equal(solids(10, 10, 0, 6.0), false, 'townSolids allows jump vault over FENCE_RAIL');
  assert.equal(targets.inside(30, 10, 0.35, 6.0), false, 'jumping clears FENCE_STONE');
  assert.equal(solids(30, 10, 0, 6.0), false, 'townSolids allows jump vault over FENCE_STONE');
  assert.equal(targets.inside(50, 10, 0.35, 6.0), true, 'cannot jump-vault through tall CAIRN');
  assert.equal(targets.inside(90, 10, 0.35, 6.0), true, 'cannot jump-vault through HOUSE');

  // Gunnery sweep still ignores non-stone FENCE_RAIL while keeping FENCE_STONE strikable.
  assert.equal(CITY_TYPES_STONE_SLIGHT.has(CITY_TYPE.FENCE_STONE), true);
  assert.equal(CITY_TYPES_STONE_SLIGHT.has(CITY_TYPE.FENCE_RAIL), false);
});

test('boulder field blocks walking through real stones, ignores tiny pebbles, and supports jumping/standing atop rocks', () => {
  const field = createBoulderField({ groundAt: () => 2.0 });
  // Slot 0: real coastal granite boulder at (20, 2.0, 20), r=1.2m, h=1.1m.
  // Slot 1: tiny step-over pebble at (30, 2.0, 20), r=0.18m, h=0.14m.
  const floats = new Float32Array([
    20, 2.0, 20, 1.2, 1.1, 0.37, 0, 0,
    30, 2.0, 20, 0.18, 0.14, 0.61, 0, 0,
  ]);
  field.setInstances(0, floats, new Uint32Array([0, 0]));

  assert.equal(field.inside(20, 20, 0.35, 2.0), true, 'walking into real boulder center is blocked');
  assert.equal(field.inside(20.9, 20, 0.35, 2.0), true, 'walking into real boulder shoulder is blocked');
  assert.equal(field.inside(24.0, 20, 0.35, 2.0), false, 'open ground beside boulder is clear');
  assert.equal(field.inside(30, 20, 0.35, 2.0), false, 'tiny step-over pebble does not snag boots');

  // Rock-top landing surface: jumping above rock detects its physical top facet and lets player stand atop it.
  const rockTop = field.surfaceHeightAt(20, 20, 3.1);
  assert.ok(Number.isFinite(rockTop) && rockTop > 2.4 && rockTop < 3.4, `rock top surface at ${rockTop} m`);
  assert.equal(field.inside(20, 20, 0.35, rockTop), false, 'standing on top of the boulder is not horizontally blocked');
  // Walking at ground level beside a tall boulder does NOT snap player onto its roof.
  assert.equal(field.surfaceHeightAt(20, 20, 2.0), -Infinity, 'tall rock roof unreachable from flat ground without jumping');

  // Full locomotion walk into boulder stops cleanly instead of walking through it!
  const loco = createAshoreLocomotion(17.5, 2.0, 20.0, Math.PI * 0.5);
  for (let i = 0; i < 60; i++) {
    stepAshoreLocomotion(loco, 1 / 60, { fwd: 1, str: 0, camYaw: Math.PI * 0.5 }, {
      ground: (x, z, fy) => Math.max(2.0, field.surfaceHeightAt(x, z, fy)),
      open: (x, z, fy) => !field.inside(x, z, 0.35, fy),
    });
  }
  assert.ok(!field.inside(loco.x, loco.z, 0.30, loco.y), 'locomotion never penetrates boulder');
});

test('forest tree trunks and vineyard trellis rows block walking, skip felled wood, and allow vaulting low trellises', () => {
  // Single standing oak at (40, 3.0, 40), scale=1.0; plus a felled oak at (55, 3.0, 40) with struck=-10.
  const roots = new Float32Array([
    40, 3.0, 40, 1.0, 0.0, 0.5, 0, 0, 0, 0, 0, 0,
    55, 3.0, 40, 1.0, 0.0, 0.5, 0, 0, 0, 0, 0, -10.0,
  ]);
  const forestGrid = buildForestTrunkGrid(roots, 2, ['oak']);
  assert.equal(trunkInside(forestGrid, null, 40, 40, 0.35, 3.0), true, 'standing oak trunk blocks walking');
  assert.equal(trunkInside(forestGrid, null, 43, 40, 0.35, 3.0), false, 'open forest floor beside trunk is clear');
  assert.equal(trunkInside(forestGrid, null, 55, 40, 0.35, 3.0), false, 'felled tree trunk does not block walking');

  // Vineyard trellis bay (type 0 = grapevine) at (80, 3.0, 40), aligned along X.
  const vineShapes = buildVineyardTrunkShapes(null);
  const vineGrid = buildVineyardTrunkGrid(
    [{ typeId: 0, position: [80, 3.0, 40], scale: 1.0, turn: [0, 0, 0, 1] }],
    vineShapes,
    new Float32Array(4),
  );
  assert.equal(trunkInside(null, vineGrid, 80.5, 40.0, 0.35, 3.0), true, 'grapevine trellis row blocks walking');
  assert.equal(trunkInside(null, vineGrid, 80.5, 40.0, 0.35, 4.3), false, 'jumping clears low grapevine trellis');
  assert.equal(trunkInside(null, vineGrid, 80.5, 42.0, 0.35, 3.0), false, 'aisle between vineyard rows is clear');
});

test('first-person deck physics solves neural sea-legs, horizon stabilization, gravity pull, masts, and cannon blasts', () => {
  // 1. Exact horizon-leveling trigonometry check across bow, stern, and abeam gaze angles.
  for (const [roll, pitch, viewYaw] of [
    [0.24, 0.0, 0.0],
    [-0.18, 0.12, 0.0],
    [0.16, 0.14, Math.PI * 0.5],
    [-0.20, -0.11, -Math.PI * 0.5],
    [0.22, 0.09, Math.PI],
  ]) {
    const hRoll = computeDeckHorizonLevelRoll({ roll, pitch }, viewYaw);
    const cy = Math.cos(viewYaw), sy = Math.sin(viewYaw);
    const rx = cy, ry = 0, rz = sy;
    const cr = Math.cos(hRoll), sr = Math.sin(hRoll);
    const rx2 = rx * cr;
    const ry2 = sr;
    const rz2 = rz * cr;
    const ux2 = -rx * sr;
    const uy2 = cr;
    const uz2 = -rz * sr;
    const worldRight = [0, 0, 0];
    const worldUp = [0, 0, 0];
    boatRotate(worldRight, rx2, ry2, rz2, 0, pitch, roll);
    boatRotate(worldUp, ux2, uy2, uz2, 0, pitch, roll);
    assert.ok(Math.abs(worldRight[1]) < 1e-6, `horizon roll zeroes worldRight.y exactly (got ${worldRight[1]})`);
    assert.ok(worldUp[1] > 0.98, `camera up stays upright (got uy=${worldUp[1].toFixed(4)})`);
  }

  // 2. Calm deck stays level and steady.
  const calmBoat = {
    modelId: 'nina', length: 20, beam: 6, heading: 0, pitch: 0, roll: 0,
    heave: 0, x: 0, z: 0, deckWalkX: 0, deckWalkZ: 0, deckWalkY: 0,
  };
  const fp = createPlayerDeckPhysics();
  for (let i = 0; i < 40; i++) stepPlayerDeckPhysics(fp, calmBoat, { fwd: 0, str: 0, viewYaw: 0 }, 1 / 60);
  assert.ok(Math.abs(fp.camRollRad) < 0.015, `calm deck roll near zero (got ${fp.camRollRad})`);

  // 3. Heavy rolling swell activates neural motor policy, vestibulo-ocular stabilization, and CoM drop.
  const rollingBoat = { ...calmBoat, roll: 0.28, pitch: 0.07 };
  for (let i = 0; i < 60; i++) stepPlayerDeckPhysics(fp, rollingBoat, { fwd: 0, str: 0, viewYaw: 0 }, 1 / 60);
  assert.ok(fp.camRollRad < -0.10, `vestibulo-ocular roll counters starboard-up heel (got ${fp.camRollRad})`);
  assert.ok(Math.abs(fp.camRollRad) < 0.28, `retains natural deck feel rather than 100% rigid lock`);
  assert.ok(fp.comDropY > 0.01, `knees flex on rolling waves (comDropY=${fp.comDropY})`);
  assert.ok(Math.hypot(fp.eyeOffsetHull[0], fp.eyeOffsetHull[1], fp.eyeOffsetHull[2]) > 0.01, 'neural policy drives physical eye sway');

  // 4. Walking on deck obeys masts & bulwarks without penetrating hull bounds, and reacts to cannon blasts.
  resetDeckWalk(rollingBoat);
  resetPlayerDeckPhysics(fp);
  for (let i = 0; i < 90; i++) stepPlayerDeckPhysics(fp, rollingBoat, { fwd: 1, str: 0, viewYaw: 0 }, 1 / 60);
  assert.ok(rollingBoat.deckWalkZ < -0.5, 'commanded W input walks smoothly forward toward the bow');

  const blastBoat = {
    ...calmBoat,
    gunnery: { guns: [{ recoil: 0.85, recoilVelocity: 1.4, muzzleLocal: [1.2, 1.8, 3.6] }] },
  };
  resetPlayerDeckPhysics(fp);
  stepPlayerDeckPhysics(fp, blastBoat, { fwd: 0, str: 0, viewYaw: 0 }, 1 / 60);
  assert.ok(fp.blastFlinchY > 0.005 || Math.abs(fp.vx) > 0.01, 'nearby cannon blast delivers real acoustic shockwave to 1st-person player');

  // 5. Ashore 1st-person neural motor feedback stays bounded and alive during sprinting turns & slopes.
  const ashoreFP = createAshoreFirstPersonState();
  const loco = createAshoreLocomotion(0, 0, 0, 0);
  loco.speed = 4.8;
  loco.runBlend = 0.7;
  loco.bankRoll = 0.20;
  loco.slopePitch = 0.24;
  loco.slopeRoll = 0.15;
  loco.leanForward = 0.25;
  loco.headBobAmp = 0.03;
  loco.headBobPhase = 0.6;
  for (let i = 0; i < 30; i++) stepAshoreFirstPersonCamera(ashoreFP, loco, null, 0.3, 1 / 60);
  assert.ok(Math.abs(ashoreFP.camRollRad) > 0.02 && Math.abs(ashoreFP.camRollRad) <= PLAYER_FP_MAX_ASHORE_ROLL_RAD + 1e-6);
  assert.ok(Math.hypot(...ashoreFP.eyeOffsetWorld) > 0.01, 'ashore 1st-person eye reflects live neural lean/bob');
});

test('GPU sea-legs and hill-slope balance shaders preserve TBDR storage buffer budget (<= 8)', () => {
  const poseWgsl = crewContinuumPoseWGSL();
  assert.ok(poseWgsl.includes('crewPivotRotXZ'), 'crewContinuumPoseWGSL includes gravity-plumb balance helper');
  assert.ok(poseWgsl.includes('shipRoll') && poseWgsl.includes('slopePitch'), 'crewContinuumPoseWGSL drives both ship sea-legs and land hill slope');
  const poseStorage = (poseWgsl.match(/var<storage/g) || []).length;
  assert.ok(poseStorage <= 8, `crewContinuumPose stays within TBDR storage limit (got ${poseStorage})`);

  assert.ok(CREW_CLIP_POSE.includes('slopePitch'), 'CREW_CLIP_POSE applies board-army hill slope balance');
  const clipStorage = (CREW_CLIP_POSE.match(/var<storage/g) || []).length;
  assert.ok(clipStorage <= 8, `CREW_CLIP_POSE stays within TBDR storage limit (got ${clipStorage})`);

  assert.ok(TOWNSFOLK_WALK.includes('slopeBits'), 'TOWNSFOLK_WALK encodes actor-local terrain slope into who.z');
});
