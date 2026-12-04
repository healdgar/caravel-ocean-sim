// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Architectural regressions for marketplace traffic collision clearance (caravans, riders, town walkers)
// and physical GPU stall vendors across both live board folk and static/mobile streets.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ROUTE_STEP_M, WALKER_VENDOR_FLAG, WALKER_WORDS, buildMarketVendorSeeds,
  computeStallVendorStation, detourPolylineAroundFurniture, furnitureObstacleHitAt,
  layTownStreets, prepareFurnitureObstacles,
} from '../js/town-streets.js';
import { boardFolkStreets, folkDoing } from '../js/board-folk.js';
import { caravanHerdSeeds, caravanPeopleWaySeeds, mergeStreetPeople } from '../js/herds.js';
import { townWalkerStride } from '../js/audio.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';
import { HERDS_STEP_WGSL } from '../js/wgsl/herds.js';

function makeMarketFurniture(cx = 100, cz = 200, stallCount = 12, ringR = 14) {
  const list = [
    { kind: 'market_cross', x: cx, y: 4.0, z: cz, yaw: 0, width: 3.6, length: 3.6, radius: 2.35, halfLen: 0, si: 0, place: 'Lisboa' },
  ];
  for (let k = 0; k < stallCount; k++) {
    const a = (k / stallCount) * Math.PI * 2 + 0.3;
    list.push({
      kind: 'stall',
      x: cx + Math.cos(a) * ringR,
      y: 4.0,
      z: cz + Math.sin(a) * ringR,
      yaw: -a,
      width: 2.8,
      length: 3.6,
      radius: 1.42,
      halfLen: 0.42,
      si: 0,
      place: 'Lisboa',
      stallIndex: k,
      marketCenter: [cx, cz],
    });
  }
  return list;
}

test('computeStallVendorStation places every vendor behind the oak counter facing inward with zero timber/post clipping', () => {
  const furniture = makeMarketFurniture(0, 0, 12, 15);
  const stalls = furniture.filter((f) => f.kind === 'stall');
  const heightAt = () => 5.2;

  for (let i = 0; i < stalls.length; i++) {
    const st = stalls[i];
    const station = computeStallVendorStation(st, { heightAt, index: i });
    assert.ok(station, `stall ${i} gets a valid station`);
    assert.equal(station.side, 'rear');
    // Convert station back to stall local space (worldToLocal).
    const c = Math.cos(st.yaw), s = Math.sin(st.yaw);
    const dx = station.x - st.x, dz = station.z - st.z;
    const lx = dx * c - dz * s;
    const lz = dx * s + dz * c;
    // Oak counter ends at lx = 1.10 m, chest ends at 0.95 m, rear corner posts at (±1.30, ±1.70).
    assert.ok(lx > 1.35 && lx < 1.55, `vendor lx=${lx.toFixed(2)} stands cleanly behind oak counter`);
    assert.ok(Math.abs(lz) <= 0.45, `vendor lz=${lz.toFixed(2)} stands wide clear of corner posts at ±1.70`);
    // Facing vector must point radially inward toward the market cross at (0, 0).
    const toCenterX = -st.x, toCenterZ = -st.z;
    const toCenterL = Math.hypot(toCenterX, toCenterZ);
    const dotInward = (station.fx * toCenterX + station.fz * toCenterZ) / toCenterL;
    assert.ok(dotInward > 0.99, `vendor faces directly across counter into the square (dot=${dotInward.toFixed(3)})`);
    assert.equal(station.y, 5.2);
  }
});

test('boardFolkStreets & layTownStreets both staff 100% of market stalls with WALKER_VENDOR_FLAG vendors', () => {
  const furniture = makeMarketFurniture(100, 200, 12, 15);
  const heightAt = () => 4.0;

  // 1. Live Castle & Commons board folk path (prioritizes genuine settlement trade souls).
  const plan = {
    si: 'all',
    day: 5,
    date: 'Spring 6, AD 1550',
    sunday: false,
    people: [
      { id: 1, name: 'João', surname: 'Silva', sex: 'm', age: 29, role: 'porter', goal: 'errand', there: 'at the market', via: 'Rua Nova', open: true, run: false, pace: 1.2, home: [40, 200], route: [40, 200, 100, 200] },
    ],
    vendors: Array.from({ length: 12 }, (_, k) => ({
      id: 500 + k, name: `Mercador ${k}`, surname: 'Costa', sex: k % 2 ? 'f' : 'm', age: 30 + k, role: k % 2 ? 'baker' : 'merchant', si: 0, settlement: 'Lisboa',
    })),
    others: [],
  };
  const live = boardFolkStreets({ plan, origin: { x: 0, z: 0 }, heightAt, furniture });
  assert.equal(live.vendorCount, 12, 'all 12 stalls staffed in live board folk');
  assert.equal(live.people, 13, '12 vendors + 1 moving walker');
  const words = new Uint32Array(live.walkers.buffer, live.walkers.byteOffset, live.walkers.length);
  for (let i = 0; i < 12; i++) {
    const flags = words[i * WALKER_WORDS + 11];
    assert.ok((flags & WALKER_VENDOR_FLAG) !== 0, `vendor ${i} carries WALKER_VENDOR_FLAG`);
    assert.equal(flags & 16, 0, 'stall vendor is never mounted on a horse');
    assert.equal(live.souls[i].vendor, true);
    assert.equal(live.souls[i].id, 500 + i, 'uses real Castle & Commons settlement soul');
    const stride = townWalkerStride(live, i, 120, 0.6, undefined, words);
    assert.ok(stride && stride.stopped, 'vendor is present and tending during daytime');
    assert.match(folkDoing(live.souls[i], stride, ROUTE_STEP_M), /^tending a .* stall at Lisboa market$/);
    assert.equal(folkDoing(live.souls[i], null, ROUTE_STEP_M), 'at home');
  }

  // 2. Static / mobile port streets path (without boardLife).
  const port = {
    regionId: 'lisbon',
    year: 1550,
    stage: 'citadel-metropolis',
    center: { x: 100, z: 200 },
    waterfront: [
      { kind: 'quay', seat: true, x: 100, y: 0, z: 235, yaw: 0, width: 40, length: 12, deck: 2.15 },
      { kind: 'slipway', seat: true, x: 75, y: 0, z: 222, yaw: 0, width: 10, length: 14 },
      { kind: 'careening', seat: true, x: 125, y: 0, z: 222, yaw: 0, width: 10, length: 14 },
    ],
    furniture,
  };
  const own = layTownStreets(port, () => 4.0, { suppressSyntheticCountryRoads: true });
  assert.ok(own, 'layTownStreets succeeds');
  assert.equal(own.vendorCount, 12, 'mobile/static streets also staff all 12 stalls');
  const ownWords = new Uint32Array(own.walkers.buffer, own.walkers.byteOffset, own.walkers.length);
  for (let i = 0; i < 12; i++) {
    assert.ok((ownWords[i * WALKER_WORDS + 11] & WALKER_VENDOR_FLAG) !== 0);
  }

  // 3. Passing `base: own` into `boardFolkStreets` never duplicates static vendors.
  const replaced = boardFolkStreets({ plan, origin: { x: 0, z: 0 }, heightAt, base: own, furniture });
  assert.equal(replaced.vendorCount, 12, 'exactly 12 vendors after live board replaces static vendors');
  const repWords = new Uint32Array(replaced.walkers.buffer, replaced.walkers.byteOffset, replaced.walkers.length);
  let flagVendors = 0;
  for (let i = 0; i < replaced.people; i++) {
    if ((repWords[i * WALKER_WORDS + 11] & WALKER_VENDOR_FLAG) !== 0) flagVendors++;
  }
  assert.equal(flagVendors, 12, 'zero duplicate WALKER_VENDOR_FLAG entries');
});

test('road caravans terminating at or crossing a market square never penetrate the market cross or stalls', () => {
  const furniture = makeMarketFurniture(0, 0, 12, 15);
  const prep = prepareFurnitureObstacles(furniture);
  const caravans = [
    // Inbound caravan terminating dead-center inside the market cross (0, 0)
    { key: 'in-1', mode: 'cart', good: 'grain', qty: 4, carts: 1, depart: 0, arrive: 5, points: [-120, 0, -40, 0, 0, 0] },
    // Outbound caravan spawning dead-center inside the market cross (0, 0)
    { key: 'out-1', mode: 'cart', good: 'wine', qty: 4, carts: 1, depart: 0, arrive: 5, points: [0, 0, 40, 0, 120, 0] },
    // Through-traffic caravan cutting straight across the market cross and stall ring
    { key: 'thru-1', mode: 'cart', good: 'salt', qty: 4, carts: 1, depart: 0, arrive: 5, points: [-120, -2, 0, 0, 120, 2] },
    // Mounted courier crossing the market square
    { key: 'rider-1', mode: 'rider', mounted: true, qty: 1, depart: 0, arrive: 5, points: [-80, 1, 0, 0, 80, -1] },
  ];
  const heightAt = () => 4.0;
  const built = caravanHerdSeeds(caravans, { x: 0, z: 0 }, null, { heightAt, furniture });
  const people = caravanPeopleWaySeeds(caravans, { x: 0, z: 0 }, null, { heightAt, furniture });
  assert.ok(built.seeds.length > 0 && people.people === 4);

  // Inspect every emitted caravan route point in `built.routes`: ZERO points inside any cross or stall footprint!
  let off = 0;
  let routeCount = 0;
  while (off + 4 <= built.routes.length) {
    const count = Math.round(built.routes[off + 2]);
    assert.ok(count >= 2);
    for (let k = 0; k < count; k++) {
      const po = off + 4 + k * 4;
      const x = built.routes[po], z = built.routes[po + 1];
      const hit = furnitureObstacleHitAt(prep, x, z, 0.85);
      assert.equal(hit, null, `route ${routeCount} pt ${k} (${x.toFixed(2)}, ${z.toFixed(2)}) must clear ${hit?.obs?.kind}`);
    }
    off += 4 + count * 4;
    routeCount++;
  }
  assert.equal(routeCount, 4);
});

test('town walker routes targeting or crossing a market square detour smoothly around the cross and stalls', () => {
  const furniture = makeMarketFurniture(0, 0, 12, 15);
  const prep = prepareFurnitureObstacles(furniture);
  const plan = {
    si: 0, day: 1, date: 'Day 1', sunday: false,
    people: [
      { id: 101, name: 'Ana', surname: 'Lopes', sex: 'm', age: 28, role: 'baker', goal: 'errand', there: 'at the market', via: 'Rua Direita', open: true, run: false, pace: 1.2, home: [-40, 0], route: [-40, 0, 0, 0] },
      { id: 102, name: 'Rui', surname: 'Dias', sex: 'm', age: 32, role: 'porter', goal: 'work', there: 'carrying', via: 'Rua Direita', open: false, run: false, pace: 1.3, home: [-40, 0], route: [-40, 0, 0, 0, 40, 0] },
    ],
    others: [],
  };
  const streets = boardFolkStreets({ plan, origin: { x: 0, z: 0 }, heightAt: () => 4.0, furniture });
  const words = new Uint32Array(streets.walkers.buffer, streets.walkers.byteOffset, streets.walkers.length);
  // Check the 2 moving walkers (placed after the 12 stall vendors).
  for (let w = streets.vendorCount; w < streets.people; w++) {
    const first = words[w * WALKER_WORDS], count = words[w * WALKER_WORDS + 1];
    assert.ok(count >= 4);
    for (let k = 0; k < count; k++) {
      const so = (first + k) * 4;
      const x = streets.samples[so], z = streets.samples[so + 2];
      const hit = furnitureObstacleHitAt(prep, x, z, 0.35);
      assert.equal(hit, null, `walker ${w} sample ${k} (${x.toFixed(2)}, ${z.toFixed(2)}) must clear ${hit?.obs?.kind}`);
    }
  }
});

test('WGSL shaders compile clean contracts for vendor flag, atomic hitch headway, and dt-damped separation', () => {
  assert.match(TOWNSFOLK_WALK, /WALKER_VENDOR_BIT/);
  assert.match(TOWNSFOLK_WALK, /maxPushLat=dt\*select/);
  assert.match(HERDS_STEP_WGSL, /struct HerdSeen \{ body: WorldBody, fate: HerdFate, avoid: vec4f \}/);
  assert.match(HERDS_STEP_WGSL, /hitchDelayM/);
  assert.match(HERDS_STEP_WGSL, /maxPushStep = dt \* select/);
});
