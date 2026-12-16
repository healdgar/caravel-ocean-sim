// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression & architectural verification suite for:
//   1. Ship deck/hold cargo roll parity (player + live GPU tradeRecords sync) & shroud/oar clearance
//   2. Prop-continuum barrel/basket lighting, normal orientation, UV neural PBR, & terminator shadows
//   3. Natural flank-hugging horse riding posture (zero splits, zero barrel penetration)
//   4. GPU top-down orthographic roof & market-stall rain shelter occlusion
//   5. Tight pedestrian avoidance bubble & smooth non-sliding sidestep motion
//   6. Stats profiler Click-to-Copy diagnostic report formatting
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boatRotate } from '../js/boat.js';
import { modelDeck } from '../js/hull.js';
import { shroudGeometry, SAIL_TACKLES, tacklePoint } from '../js/rigging.js';
import { shipContinuumTurn } from '../js/ship-continuum.js';
import {
  buildPlayerVesselCargoSlots,
  buildTradeVesselCargoSlots,
  shipPoseQuaternion,
} from '../js/vessel-cargo.js';
import {
  VESSEL_CARGO_GPU_RECORD_FLAG,
  vesselCargoPlaceWGSL,
} from '../js/wgsl/vessel-cargo.js';
import { PROP_CONTINUUM_MATERIAL_SPEC } from '../js/wgsl/prop-continuum.js';
import { SHADOW_SAMPLE } from '../js/wgsl/shadows.js';
import { WEATHER_RENDER } from '../js/wgsl/weather.js';
import { fitRainShelterFrame, RAIN_SHELTER_HALF_SPAN_M, RAIN_SHELTER_RES } from '../js/weather.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';
import { WORLD_BODY_CAPTAIN_RADIUS } from '../js/world-bodies.js';
import { formatProfilerCopyReport, GPU_PASS_NAMES } from '../js/profiler.js';
import { createCompany } from '../js/crew.js';

function quatRotate(q, v) {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

test('1. Ship deck/hold cargo rolls with exact boatRotate parity and reads live GPU tradeRecords', () => {
  for (let deg = 0; deg < 360; deg += 15) {
    const h = (deg * Math.PI) / 180;
    for (const pitch of [-0.24, 0.0, 0.24]) {
      for (const roll of [-0.34, 0.0, 0.34]) {
        const local = [1.35, 0.72, -1.85];
        const expected = [0, 0, 0];
        boatRotate(expected, local[0], local[1], local[2], h, pitch, roll);
        const q = shipPoseQuaternion(h, pitch, roll);
        const qCanon = shipContinuumTurn(h, pitch, roll);
        const actual = quatRotate(q, local);
        const err = Math.hypot(expected[0] - actual[0], expected[1] - actual[1], expected[2] - actual[2]);
        assert.ok(err < 1e-6, `heading=${deg} pitch=${pitch} roll=${roll} drift=${err}`);
        assert.ok(Math.hypot(q[0] - qCanon[0], q[1] - qCanon[1], q[2] - qCanon[2], q[3] - qCanon[3]) < 1e-6);
      }
    }
  }

  const wgsl = vesselCargoPlaceWGSL({
    propIds: { 'oak-barrel': 3, 'cargo-crate': 4, 'grain-sacks': 9, 'water-amphora': 11, 'cloth-bale': 19 },
  });
  assert.ok(!/\bdiscard\b/.test(wgsl), 'vesselCargoPlaceWGSL has zero discard');
  assert.match(wgsl, /@binding\(4\)\s+var<storage,\s*read>\s+tradeRecords: array<ContinuumRecord>/);
  assert.match(wgsl, /tvRec\.place\.x \+ params\.tradeOffX/);
  assert.match(wgsl, /hullQuat = normalize\(tq\)/);
  assert.match(wgsl, /rec\.spare = vec4u\(0u, hullIdx, cat, variant\)/);
  assert.equal(VESSEL_CARGO_GPU_RECORD_FLAG, 0x80000000);

  // Nina deck provisions must sit cleanly clear of foremast/mainmast shroud deadeyes & tackles.
  const ninaSlots = buildPlayerVesselCargoSlots('nina').filter((s) => s.deck && s.cat === 1);
  const shroudFeet = [];
  for (let m = 0; m < 2; m++) {
    for (const side of [-1, 1]) shroudFeet.push(...shroudGeometry(m, side).feet);
  }
  const tackles = SAIL_TACKLES.slice(0, 2).map((t) => tacklePoint(t.mast, -10));
  for (const s of ninaSlots) {
    for (const f of shroudFeet) {
      const d = Math.hypot(s.x - f[0], s.z - f[2]);
      assert.ok(d > 0.35, `nina ${s.prop} at (${s.x.toFixed(2)}, ${s.z.toFixed(2)}) clears shroud foot (${f[0].toFixed(2)}, ${f[2].toFixed(2)}) by ${d.toFixed(2)} m`);
    }
    for (const tk of tackles) {
      const d = Math.hypot(s.x - tk[0], s.z - tk[2]);
      assert.ok(d > 0.35, `nina ${s.prop} clears tackle (${tk[0].toFixed(2)}, ${tk[2].toFixed(2)}) by ${d.toFixed(2)} m`);
    }
  }

  // Rowing vessels stow provisions on centerline clear of oars and thwarts.
  for (const rowId of ['lusoria', 'oseberg', 'taino-canoe']) {
    const rowSlots = buildPlayerVesselCargoSlots(rowId);
    assert.ok(rowSlots.length >= 4, `${rowId} has stowed centerline slots`);
    for (const s of rowSlots) {
      assert.equal(s.x, 0, `${rowId} ${s.prop} sits on centerline clear of oar looms`);
    }
  }

  // Trade vessel ocean archetypes sit flush on each hull's real modelDeck(z).
  const archModels = { 0: 'pinta', 1: 'pinta', 2: 'santa-maria', 3: 'santa-maria', 5: 'nina', 6: 'nina' };
  for (const [archIdxStr, modelId] of Object.entries(archModels)) {
    const slots = buildTradeVesselCargoSlots(Number(archIdxStr));
    for (const s of slots) {
      const expectedY = modelDeck(modelId, s.z);
      assert.ok(Math.abs(s.y - expectedY) < 1e-6, `arch ${archIdxStr} (${modelId}) ${s.prop} sits flush on deck (${s.y} vs ${expectedY})`);
    }
  }
});

test('2. Prop-continuum uses view-oriented normals, UV-space neural PBR, unperturbed nGeom shadows, and smooth terminator', () => {
  const wgsl = PROP_CONTINUUM_MATERIAL_SPEC.wgsl();
  assert.ok(!/\bdiscard\b/.test(wgsl), 'prop-continuum shade has zero discard');
  assert.match(wgsl, /dot\(rawN,toEye\)>=0\.0/, 'never flips outward normals on clockwise-wound Tripo faces');
  assert.match(wgsl, /let npbrUV=select\(v\.uv\*1\.45,worldUV,plain\)/, 'locks neural PBR detail to object UV on textured props');
  assert.match(wgsl, /let shadowSample=vesselShadow\(v\.world,nGeom\)/, 'passes smooth unperturbed geometric normal to vesselShadow');
  assert.match(wgsl, /let geomSunHoriz=smoothstep\(-0\.08,0\.12,dot\(nGeom,sun\)\)/, 'prevents normal-map light leak across shadow terminator');

  const vsBody = SHADOW_SAMPLE.slice(SHADOW_SAMPLE.indexOf('fn vesselShadow('), SHADOW_SAMPLE.indexOf('fn waterVesselShadow('));
  assert.match(vsBody, /let facing=select\(-1\.0,1\.0,nl>=-0\.12\);/, 'vesselShadow keeps outward normal bias smoothly past grazing terminator');
});

test('3. Rain shelter orthographic frame projects roofs and market stalls accurately at any worldOffset', () => {
  const shadow = new Float32Array(28);
  const params = new Float32Array(8);
  const woX = 1240.5, woZ = -3810.25;
  const stallUnshifted = { x: -412.2, y: 12.38, z: -5891.6 }; // market stall canopy top
  const fitted = fitRainShelterFrame(shadow, params, {
    centerX: stallUnshifted.x + 3.1,
    centerZ: stallUnshifted.z - 2.4,
    worldOffsetX: woX,
    worldOffsetZ: woZ,
    topY: 96,
    bottomY: -16,
    halfSpan: RAIN_SHELTER_HALF_SPAN_M,
    resolution: RAIN_SHELTER_RES,
    enabled: true,
  });

  // Simulate continuumShadowVS projection: SH.lightView * vec4(s.world - SH.origin, 1)
  const rx = stallUnshifted.x - shadow[16];
  const ry = stallUnshifted.y - shadow[17];
  const rz = stallUnshifted.z - shadow[18];
  const ndcX = shadow[0] * rx + shadow[4] * ry + shadow[8] * rz + shadow[12];
  const ndcY = shadow[1] * rx + shadow[5] * ry + shadow[9] * rz + shadow[13];
  const depth = shadow[2] * rx + shadow[6] * ry + shadow[10] * rz + shadow[14];
  const rasterUvX = ndcX * 0.5 + 0.5;
  const rasterUvY = -ndcY * 0.5 + 0.5;

  // Simulate rainVS lookup for a drop in live camera-world space directly below the stall canopy
  const dropWorldX = stallUnshifted.x + woX;
  const dropWorldZ = stallUnshifted.z + woZ;
  const lookupUvX = (dropWorldX - params[0]) * params[2] + 0.5;
  const lookupUvY = (dropWorldZ - params[1]) * params[2] + 0.5;
  const decodedRoofY = params[4] - depth * params[5];

  assert.ok(Math.abs(lookupUvX - rasterUvX) < 1e-6, `UV.x exact match (${lookupUvX} vs ${rasterUvX})`);
  assert.ok(Math.abs(lookupUvY - rasterUvY) < 1e-6, `UV.y exact match (${lookupUvY} vs ${rasterUvY})`);
  assert.ok(Math.abs(decodedRoofY - stallUnshifted.y) < 1e-4, `roofY round-trips (${decodedRoofY} vs ${stallUnshifted.y})`);
  assert.ok(fitted.texel <= 0.30, `shelter texel resolution crisp enough for 2.8m stalls (${fitted.texel.toFixed(3)} m)`);

  const weatherCode = WEATHER_RENDER.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\bdiscard\b/.test(weatherCode), 'WEATHER_RENDER has zero discard statements');
  assert.match(WEATHER_RENDER, /var shelterDepth:texture_depth_2d/);
  assert.match(WEATHER_RENDER, /let roofY=S\.range\.x-dMin\*S\.range\.y;/);
  assert.match(WEATHER_RENDER, /if\(p\.y<roofY\+0\.08\)\{/);
});

test('4. Pedestrian avoidance uses tight human personal-space bubble and smooth non-sliding sidestep without clock-wrap vanish', () => {
  assert.ok(WORLD_BODY_CAPTAIN_RADIUS <= 0.34, `captain body radius is realistic human width (${WORLD_BODY_CAPTAIN_RADIUS})`);
  assert.match(TOWNSFOLK_WALK, /let lookGap=select\(select\(select\(1\.35,0\.62,isCap\),2\.0,isMount\),2\.8,isStat\|\|isVeh\);/);
  assert.match(TOWNSFOLK_WALK, /let stopGap=select\(select\(0\.65,0\.24,isCap\),1\.10,isVeh\|\|isMount\);/);
  assert.match(TOWNSFOLK_WALK, /let capSide=select\(1\.0,select\(-1\.0,1\.0,lat<0\.0\),abs\(lat\)>0\.14\);/);
  assert.match(TOWNSFOLK_WALK, /let maxClockBack=max\(0\.0,inLeg-0\.08\);/);
  assert.match(TOWNSFOLK_WALK, /let effWalked=walked\+select\(0\.0,time\*min\(sidestepSpeed,0\.95\),stopped&&sidestepSpeed>0\.14\);/);
  assert.match(TOWNSFOLK_WALK, /if\(stopped&&sidestepSpeed<=0\.14\)\{/);
});

test('5. Stats profiler Click-to-Copy formatter outputs structured build, GPU, census, and pass data', () => {
  const report = formatProfilerCopyReport({
    build: 'v1.0.1278 (abc1234)',
    url: 'https://sixcailloux.com/waterworld/?region=lisbon',
    adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Max' },
    userAgent: 'Mozilla/5.0 Chrome/135',
    scene: { region: 'lisbon', mode: 'ashore', ship: 'nina', camPos: [-120.4, 8.2, -5920.1], weather: 'rain=0.80 clouds=0.75 wind=8.0m/s', msaa: 4 },
    summary: '60.0 fps · 16.7 ms/frame\nTriangles (demand): 1.20M of 3.0M',
    gpuText: 'GPU sampled window  6.40 ms\nScene                   3.10 ms',
    gpuSnapshot: { medianMs: 6.2, p95Ms: 7.8, sampleCount: 42 },
    stageText: 'Scene: 3.1 ms · Shadows: 1.4 ms',
    bloomText: 'Bloom alone: 0.45 ms',
    neuralText: 'Neural pass alone (wgsl): 0.82 ms',
  });
  assert.match(report, /=== Waterworld Performance & GPU Stats ===/);
  assert.match(report, /Build: v1\.0\.1278 \(abc1234\)/);
  assert.match(report, /GPU: apple · metal-3 · Apple M3 Max/);
  assert.match(report, /Scene: region=lisbon · mode=ashore · ship=nina/);
  assert.match(report, /median 6\.20 ms · p95 7\.80 ms · samples 42/);
  assert.match(report, /Isolated GPU Stage Breakdown/);
  assert.match(report, /Bloom alone: 0\.45 ms/);
  assert.match(report, /Neural pass alone \(wgsl\): 0\.82 ms/);

  for (const requiredPass of [
    'Cut: marine flora',
    'Cut: marine fauna',
    'Land near canvas shadows',
    'Land near canvas shadow pack',
  ]) {
    assert.ok(GPU_PASS_NAMES.includes(requiredPass), `GPU_PASS_NAMES must include "${requiredPass}"`);
  }
});

test('6. Nina deck provision barrels stay strictly clear of all 24 full-watch crew stations', () => {
  const company = createCompany(undefined, 'nina', { fullWatch: true });
  const slots = buildPlayerVesselCargoSlots('nina').filter((s) => s.deck && s.prop === 'oak-barrel');
  assert.ok(slots.length >= 4);
  for (const slot of slots) {
    for (const person of company.crew) {
      const z0 = Math.min(person.z, ...(person.route || [person.z]));
      const z1 = Math.max(person.z, ...(person.route || [person.z]));
      const cz = Math.max(z0, Math.min(z1, slot.z));
      const distM = Math.hypot((slot.x - person.x) * (6 / 3.6), (slot.z - cz) * (20 / 12));
      assert.ok(
        distM >= 0.72,
        `nina oak-barrel at (${slot.x.toFixed(2)}, ${slot.z.toFixed(2)}) too close (${distM.toFixed(2)} m) to crew ${person.stationKey}`,
      );
    }
  }
});
