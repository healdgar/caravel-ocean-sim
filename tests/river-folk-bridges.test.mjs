// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Architectural regression tests for:
// 1. Elevated-river townsfolk rejection, bridge corridor capture & handrail clamping (including exact east-west bridges)
// 2. Wooden & stone bridge approach ramp seating + continuum card Nyquist/sphere preservation
// 3. Multi-settlement Castle & Commons villager population (Lisboa, Cacilhas & all secondary towns)
// 4. GPU-phase-locked caravan driver/rider wiring and pasture elevated-river rejection
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { test } from 'node:test';

import { boardFolkStreets, boardFolkStreetsAsync } from '../js/board-folk.js';
import { bridgeSurfaceAt, unpackRouteHalfWidthSlope, WALKER_WORDS } from '../js/town-streets.js';
import { assignStreetMountsToWalkers } from '../js/townsfolk.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';
import { boardRoadCrossings, buildHerdsFromBoardPlaces } from '../js/old-world-board.js';
import { computeContinuumTightSpherePair } from '../js/continuum-format.js';
import { continuumModuleWGSL } from '../js/wgsl/continuum-cut.js';
import { BAKED_BOARDS } from '../js/board-model.js';
import { generateProceduralCoastalPack } from '../js/coastal-world.js';
import { registerBakedBoard } from '../js/old-world.js';
import { terrainSurfaceSample } from '../js/terrain-model.js';
import { openBoard } from '../scripts/board-host.mjs';

const makePerson = (id, route, extra = {}) => ({
  id, name: `Villager ${id}`, surname: 'Silva', sex: id % 2 ? 'f' : 'm', age: 28,
  role: 'baker', goal: 'work', there: 'at work', via: 'the lane', open: true, run: false, pace: 1.2,
  home: [route[0], route[1]], route, ...extra,
});
const makePlan = (people, others = []) => ({ si: 'all', day: 1, date: 'Spring 1, AD 1550', sunday: false, people, others });

test('elevated-river townsfolk rejection segments unbridged crossings and clamps lateral probes clear of water', async () => {
  const origin = { x: 0, z: 0 };
  // Elevated river at x in [20, 42]: water surface wy = 6.6 m, carved bed y = 5.1 m, dry banks y = 8.4 m.
  const heightAt = (x, _z) => (x >= 20 && x <= 42 ? 5.1 : 8.4);
  const inlandWaterAt = (x, _z) => (x >= 20 && x <= 42 ? { wy: 6.6, depth: 1.5, hw: 11, kind: 'river' } : null);
  const crossRiver = makePerson(1, [0, 0, 50, 0]);

  const res = boardFolkStreets({ plan: makePlan([crossRiver]), origin, heightAt, inlandWaterAt });
  assert.equal(res.people, 1, 'walker keeps longest dry stretch');
  for (let k = 0; k < res.samples.length; k += 4) {
    const sx = res.samples[k], sy = res.samples[k + 1];
    assert.ok(sx < 20 || sx > 42, `sample x=${sx} must never enter elevated river [20, 42]`);
    assert.ok(sy >= 8.0, `sample y=${sy} must stay on dry bank`);
  }

  // Coarse heightmap smear inside river channel (y=7.2 > wy=6.6, but inlandWaterAt reports kind:'river') is still blocked.
  const smearedHeightAt = (x, _z) => (x >= 20 && x <= 42 ? 7.2 : 8.4);
  const resSmear = await boardFolkStreetsAsync({ plan: makePlan([crossRiver]), origin, heightAt: smearedHeightAt, inlandWaterAt }, { budgetMs: 0 });
  assert.equal(resSmear.people, 1);
  for (let k = 0; k < resSmear.samples.length; k += 4) {
    assert.ok(resSmear.samples[k] < 20 || resSmear.samples[k] > 42, 'smeared bank height inside river channel is still rejected');
  }

  // Walking parallel to the river bank at x = 19.6 (river starts at x = 20): lateral probe must clamp tight (< 0.4 m).
  const alongBank = makePerson(2, [19.6, 0, 19.6, 20]);
  const bankRes = boardFolkStreets({ plan: makePlan([alongBank]), origin, heightAt, inlandWaterAt });
  assert.equal(bankRes.people, 1);
  for (let k = 0; k < bankRes.samples.length; k += 4) {
    const [hw] = unpackRouteHalfWidthSlope(bankRes.samples[k + 3]);
    assert.ok(hw <= 0.25, `riverbank walker halfWidth=${hw} must clamp clear of river edge`);
  }
});

test('bridgeSurfaceAt wide capture and east-west (ux=1, uz=0) bridge handrail clamping keep walkers dry on deck', () => {
  // Exact east-west wooden footbridge (uz === 0 tests the 0 || 1 axis bug fix!).
  const bridges = [{
    x: 30, z: 0, ux: 1, uz: 0, length: 30, halfWidth: 1.6, deckY: 9.0, isStone: false, collapsed: false,
    ramps: { neg: { run: 6, drop: 1.5 }, pos: { run: 6, drop: 1.5 } },
  }];
  // Probe 2.6 m laterally off centerline: default 0.28 margin misses, 1.8 m capture margin hits cleanly!
  assert.equal(bridgeSurfaceAt(30, 2.6, bridges), null, 'default narrow margin misses 2.6 m off-axis');
  const wideHit = bridgeSurfaceAt(30, 2.6, bridges, { captureMargin: 1.8 });
  assert.ok(wideHit && Math.abs(wideHit.y - 9.06) < 1e-6, 'wide 1.8 m capture hits east-west bridge deck');
  assert.ok(Math.abs(wideHit.signedAlong) < 1e-6 && Math.abs(wideHit.signedAcross - 2.6) < 1e-6, 'east-west axis keeps exact along/across');

  // Route shifted 2.4 m north of bridge centerline across an elevated river: snaps inside handrails with onDeck=true.
  const heightAt = (x, _z) => (x >= 16 && x <= 44 ? 5.1 : 8.5);
  const inlandWaterAt = (x, _z) => (x >= 16 && x <= 44 ? { wy: 6.6, depth: 1.5, hw: 14, kind: 'river' } : null);
  const bridgeAt = (x, z) => bridgeSurfaceAt(x, z, bridges, { captureMargin: 1.8 });
  const crossingWalker = makePerson(3, [5, 2.4, 55, 2.4]);
  const res = boardFolkStreets({ plan: makePlan([crossingWalker]), origin: { x: 0, z: 0 }, heightAt, bridgeAt, inlandWaterAt });
  assert.equal(res.people, 1);
  let onBridgeSamples = 0;
  for (let k = 0; k < res.samples.length; k += 4) {
    const sx = res.samples[k], sy = res.samples[k + 1], sz = res.samples[k + 2];
    const [hw, , onDeck] = unpackRouteHalfWidthSlope(res.samples[k + 3]);
    if (sx >= 16 && sx <= 44) {
      onBridgeSamples++;
      assert.ok(Math.abs(sz) <= 1.25, `bridge walker z=${sz} clamped inside handrails`);
      assert.ok(sy >= 8.9, `bridge walker y=${sy} stays on elevated deck`);
      assert.equal(onDeck, true, 'bridge sample sets onDeck=true');
      assert.ok(Math.abs(sz) + hw <= wideHit.halfWidth, 'lateral halfWidth stays within handrails');
    }
  }
  assert.ok(onBridgeSamples >= 20, `expected >= 20 clamped bridge samples, got ${onBridgeSamples}`);
});

test('boardRoadCrossings bridges grid/wallst/alley streets and buildHerdsFromBoardPlaces rejects elevated rivers', () => {
  const rivers = [{ points: [0, -40, 8, 0, 40, 8] }];
  const places = [{
    streets: [
      { kind: 'grid', points: [-25, -20, 25, -20] },
      { kind: 'alley', points: [-25, 20, 25, 20] },
      { kind: 'wallst', points: [-25, 0, 25, 0] },
    ],
  }];
  const crossings = boardRoadCrossings([], rivers, places);
  assert.equal(crossings.length, 3, 'grid, wallst, and alley river crossings are bridged');
  const byZ = (z) => crossings.find((c) => Math.abs(c.z - z) < 1);
  assert.equal(byZ(-20).stone, true, 'a paved grid street crosses on a stone bridge');
  assert.equal(byZ(0).stone, true, 'the wall street crosses on a stone bridge');
  assert.equal(byZ(20).stone, false, 'an alley crosses on a wooden footbridge');

  // Pasture herds must reject elevated rivers (y = 5.5 < wy = 6.6) while populating dry pastures (y = 9.0).
  const LAND = { PASTURE: 1, FALLOW: 2, OLIVES: 3, CORN: 4, WOOD: 5, SCRUB: 6 };
  const grid = { n: 2, step: 100, x0: -100, z0: -100 };
  const town = { urban: new Float32Array(4), inland: new Float32Array(4).fill(50) };
  const placesList = [{ x: 0, z: 0, herds: { cattle: 12, sheep: 12, horses: 0, swine: 0 } }];
  const fields = [
    { x: -30, z: 0, place: 0, heading: 0 }, // inside elevated river!
    { x: 30, z: 0, place: 0, heading: 0 },  // dry pasture!
  ];
  const uses = [{ kind: LAND.PASTURE }, { kind: LAND.PASTURE }];
  const herds = buildHerdsFromBoardPlaces({
    places: placesList, fields, uses, town, grid, ox: 0, oz: 0,
    heightAt: (x) => (x < 0 ? 5.5 : 9.0),
    inlandWaterAt: (x) => (x < 0 ? { wy: 6.6, hw: 20, kind: 'river' } : null),
    edgeOf: () => 20,
    inside: () => true,
    nearPad: () => false,
    streetEdge: () => 10,
    LAND,
    fieldAt: (arr) => arr[0],
  });
  assert.ok(herds && herds.length >= 8, 'dry pasture receives livestock');
  for (let i = 0; i < herds.length; i += 8) {
    assert.ok(herds[i] > 0, `animal x=${herds[i]} must not spawn in elevated river`);
  }
});

test('wooden bridge ramps preserve full card spheres, resist premature 64x64 card meltdown, and seat flush on Lisbon Bridge #9', () => {
  const selectWGSL = continuumModuleWGSL({ pass: 'select' });
  assert.match(selectWGSL, /cardSpan=select\(span,max\(span,2\.0\*reach\*0\.28\*focal\/away\),hasCards\)/);

  const gz = fs.readFileSync('assets/city-continuum/atlas.bin.gz');
  const buf = zlib.gunzipSync(gz);
  const words = new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const { tightSpheres, aboveGroundSpheres } = computeContinuumTightSpherePair(words, -2.2);
  // Upright house (id 0) keeps buried-footing clipping; descending bridge ramps (623..626) keep full vertical sphere.
  assert.ok(aboveGroundSpheres[3] < tightSpheres[3], 'upright house clips underground foundation plinth');
  for (const rampId of [623, 624, 625, 626]) {
    assert.equal(aboveGroundSpheres[rampId * 4 + 3], tightSpheres[rampId * 4 + 3], `FOOTBRIDGE_RAMP[${rampId}] preserves full vertical sphere for cards`);
  }

  // Lisbon runtime 513 grid: Bridge #9 (-27, -2.6) has seated ramps at BOTH ends with zero floating gap at sill.
  const baked = JSON.parse(fs.readFileSync(BAKED_BOARDS['lisbon:1550'], 'utf8'));
  const region = { ...baked.region, size: 513, biomeSize: 128, albedoSize: 256, year: 1550 };
  const sN = Math.round(Math.sqrt(baked.survey.length));
  const heights = new Float32Array(513 * 513);
  for (let j = 0; j < 513; j++) for (let i = 0; i < 513; i++) {
    const sx = (i / 512) * (sN - 1), sy = (j / 512) * (sN - 1);
    const x0 = Math.min(sN - 2, Math.floor(sx)), y0 = Math.min(sN - 2, Math.floor(sy));
    const tx = sx - x0, ty = sy - y0;
    heights[j * 513 + i] = (baked.survey[y0 * sN + x0] * (1 - tx) + baked.survey[y0 * sN + x0 + 1] * tx) * (1 - ty)
      + (baked.survey[(y0 + 1) * sN + x0] * (1 - tx) + baked.survey[(y0 + 1) * sN + x0 + 1] * tx) * ty;
  }
  registerBakedBoard(baked);
  const pack = generateProceduralCoastalPack(region, {}, heights);
  const br9 = pack.port.country.bridges.find((b) => Math.abs((b.x - region.x) + 27.0) < 4);
  assert.ok(br9 && br9.ramps.neg && br9.ramps.pos, 'Lisbon wooden bridge #9 has physical approach ramps on both ends');
  for (const dir of [-1, 1]) {
    const ramp = dir < 0 ? br9.ramps.neg : br9.ramps.pos;
    const ex = br9.x + br9.ux * dir * (br9.length * 0.5 + ramp.run);
    const ez = br9.z + br9.uz * dir * (br9.length * 0.5 + ramp.run);
    const gy = terrainSurfaceSample(pack.heights, ex, ez, region);
    const sillY = br9.deckY + 0.06 - ramp.drop;
    assert.ok(sillY - gy <= 0.25, `Bridge #9 dir=${dir} sill (${sillY.toFixed(2)}) seats solidly into embankment (${gy.toFixed(2)})`);
  }
});

test('runtime.js folk("all") populates Cacilhas and EVERY settlement on lisbon-1550.world dynamically by proximity', async () => {
  const baked = JSON.parse(fs.readFileSync(BAKED_BOARDS['lisbon:1550'], 'utf8'));
  const worldBytes = fs.readFileSync('assets/boards/lisbon-1550.world');
  const open = await openBoard(baked.request, { world: new Uint8Array(worldBytes) });
  try {
    const lisboaPos = baked.board.places[0];
    const cacilhas = baked.board.places.find((p) => p.name === 'Cacilhas');
    assert.ok(cacilhas, 'Cacilhas exists on Lisbon board');

    const atLisboa = await open.hook('folk', 'all', { focus: { x: lisboaPos.x, z: lisboaPos.z }, most: 640, others: 20 });
    assert.equal(atLisboa.settlements.length, baked.board.places.length, 'every settlement on the board is represented');
    for (const s of atLisboa.settlements) {
      assert.ok(s.count >= 10, `settlement ${s.name} must have >=10 live villagers even from Lisboa (got ${s.count})`);
    }
    const idsLisboa = new Set(atLisboa.people.map((p) => p.id));
    assert.equal(idsLisboa.size, atLisboa.people.length, 'zero duplicate person IDs across settlements');
    assert.ok(atLisboa.people.every((p) => Array.isArray(p.route) && p.route.length >= 4), 'every villager has a walkable route');

    // Flying to Cacilhas gives Cacilhas rich town life while Lisboa and all other settlements stay populated.
    const atCacilhas = await open.hook('folk', 'all', { focus: { x: cacilhas.x, z: cacilhas.z }, most: 640, others: 20 });
    const cacEntry = atCacilhas.settlements.find((s) => s.name === 'Cacilhas');
    const lisEntry = atCacilhas.settlements.find((s) => s.name === 'Lisboa');
    assert.ok(cacEntry && cacEntry.count >= 250, `Cacilhas receives rich crowd when focused (got ${cacEntry?.count})`);
    assert.ok(lisEntry && lisEntry.count >= 30, `Lisboa remains populated when viewing Cacilhas (got ${lisEntry?.count})`);
    for (const s of atCacilhas.settlements) {
      assert.ok(s.count >= 10, `settlement ${s.name} stays populated when focused on Cacilhas (got ${s.count})`);
    }

    // Single-settlement call remains backward-compatible.
    const onlySeat = await open.hook('folk', 0, { focus: { x: lisboaPos.x, z: lisboaPos.z }, most: 24, others: 5 });
    assert.equal(onlySeat.si, 0);
    assert.ok(onlySeat.people.length >= 20 && onlySeat.others.length === 5);
  } finally {
    await open.close();
  }
});

test('TOWNSFOLK_WALK, townsfolk.js, and main.js wire CARAVAN_POSE_FLAG, bridge clamping, and multi-settlement reach', () => {
  assert.match(TOWNSFOLK_WALK, /let isCaravanPose=\(w\.flags&32u\)!=0u;/);
  assert.match(TOWNSFOLK_WALK, /let onRigidDeck=baseCenter\.onDeck>0\.5;/);
  assert.match(TOWNSFOLK_WALK, /max\(continuumGroundLift\((?:position|worldPos)\.xz\),-0\.55\)/);
  assert.match(TOWNSFOLK_WALK, /isPriority=.*isCaravanPose/);

  // assignStreetMountsToWalkers must never promote walking caravan drivers (flag 32) to urban mounts.
  const n = 20;
  const buf = new ArrayBuffer(n * WALKER_WORDS * 4);
  const f = new Float32Array(buf), u = new Uint32Array(buf);
  const samples = new Float32Array(n * 16 * 4);
  for (let i = 0; i < n; i++) {
    const at = i * WALKER_WORDS;
    u[at] = i * 16; u[at + 1] = 16; f[at + 3] = 1.2; f[at + 8] = 50;
    u[at + 11] = i < 4 ? (2 | 4 | 32) : (2 | 4);
  }
  assignStreetMountsToWalkers({ walkers: f, samples, people: n }, { indigenous: false });
  for (let i = 0; i < 4; i++) {
    assert.equal((u[i * WALKER_WORDS + 11] & 16), 0, `caravan driver ${i} must not receive urban STREET_MOUNT_FLAG`);
  }

  const mainSrc = fs.readFileSync('js/main.js', 'utf8');
  assert.match(mainSrc, /boardLife\.folk\('all'/);
  assert.match(mainSrc, /inlandWaterAt:\(px,pz\)=>terrain\.inlandWaterAt/);
  assert.match(mainSrc, /bridgeSurfaceAt\(px,pz,bridges,\{captureMargin:1\.8\}\)/);
  assert.match(mainSrc, /herds\.setCaravans\(combinedRoad,origin,bridges,\{heightAt,inlandWaterAt,bridgeAt(?:,furniture)?(?:,solids)?\}\)/);
  assert.match(mainSrc, /caravanPeopleWaySeeds\(combinedRoad,origin,bridges,\{heightAt,inlandWaterAt,bridgeAt,(?:furniture,)?(?:solids,)?indigenous\}\)/);
  assert.match(mainSrc, /mergeStreetPeople\(townStreets,port\.caravanPeople,\{prepend:true\}\)/);
});
