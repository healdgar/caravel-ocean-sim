// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression tests for:
//   1. Bridge-snapped caravans & mounts (no 0 <-> deckY interpolation sweeping under planks,
//      strict bridge lateral clamping in HERDS_STEP_WGSL, packed onDeck in caravanRiderWaySeeds,
//      and off-bridge elevated-river rejection via inlandWaterAt).
//   2. Canonically straightened Tripo H3.1 cattle rest neck & uniform rigid-skull weights in
//      assets/wildlife/livestock-1550.bin + rebaked assets/animal-continuum/manifest.json.
//   3. 100% GPU-phase-locked ox-cart/wagon/coach drivers, drovers, and mounted road riders via
//      caravanPeopleWaySeeds, mergeStreetPeople, buildStreetMountSeeds, and HERDS_STEP_WGSL.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CARAVAN_POSE_FLAG,
  STREET_MOUNT_FLAG,
  buildStreetMountSeeds,
  caravanHerdSeeds,
  caravanPeopleWaySeeds,
  caravanRiderWaySeeds,
  evaluateHerdStateAt,
  mergeStreetPeople,
} from '../js/herds.js';
import { HERD_SEED_FLOATS, HERDS_STEP_WGSL } from '../js/wgsl/herds.js';
import { WALKER_WORDS, packRouteHalfWidthSlope, unpackRouteHalfWidthSlope } from '../js/town-streets.js';
import { getLivestockMeshes } from '../js/models/livestock-meshes.js';
import { ANIMAL_CONTINUUM_GRAZE_PITCH, validateAnimalContinuumManifest } from '../js/animal-continuum.js';

function countStorageBindings(wgsl) {
  return (wgsl.match(/var<\s*storage\b/g) || []).length;
}

test('bridge-crossing caravans snap inside handrails and never interpolate deckY from 0 to deck height beneath planks', () => {
  // Elevated Lisbon-like river: river surface wy = 6.6 m, carved riverbed y = 5.1 m,
  // banks at y = 8.8 m, wooden footbridge spanning x = [-14, +14] at z = 0, deckY = 9.2 m, halfWidth = 1.6 m.
  const bridge = {
    x: 0,
    z: 0,
    ux: 1,
    uz: 0,
    length: 28,
    halfWidth: 1.6,
    deckY: 9.2,
    isStone: false,
    collapsed: false,
    ramps: {
      neg: { run: 2.5, drop: 0.4 },
      pos: { run: 2.5, drop: 0.4 },
    },
  };
  const heightAt = (x, _z) => (Math.abs(x) < 12 ? 5.1 : 8.8);
  const inlandWaterAt = (x, _z) => (Math.abs(x) < 11 ? { wy: 6.6, depth: 1.5 } : null);

  // Road polyline intentionally offset 1.9 m laterally (outside narrow 1.80 m strip, inside widened capture corridor).
  const road = [{
    key: 'bridge-cart',
    mode: 'cart',
    good: 'wine',
    qty: 4,
    carts: 1,
    depart: 0,
    arrive: 2,
    points: [-45, 1.9, 45, 1.9],
  }];

  const laid = caravanHerdSeeds(road, { x: 0, z: 0 }, [bridge], { heightAt, inlandWaterAt });
  assert.ok(laid.seeds.length === 3 * HERD_SEED_FLOATS, '1 ox-cart/wain + 2 draft beasts');

  const count = laid.routes[2];
  let bridgedPts = 0;
  for (let i = 0; i < count; i++) {
    const o = 4 + i * 4;
    const x = laid.routes[o], z = laid.routes[o + 1], deckY = laid.routes[o + 3];
    if (deckY > 0.25) {
      bridgedPts++;
      // Snapped cleanly onto bridge centerline inside handrails (marginFromRail = 0.95 -> safeAcross <= 0.41 m).
      assert.ok(Math.abs(z) <= 0.55, `bridged waypoint snapped inside rails (x=${x.toFixed(2)}, z=${z.toFixed(2)})`);
      assert.ok(deckY >= 8.75 && deckY <= 9.35, `bridge deck/ramp elevation preserved (${deckY.toFixed(2)})`);
    }
  }
  assert.ok(bridgedPts >= 10, `densely subdivided bridge points (${bridgedPts})`);

  // Sweep densely across the entire crossing: animal & vehicle heights MUST NEVER dip beneath bridge planks!
  for (let step = 0; step <= 180; step++) {
    const st = evaluateHerdStateAt(laid.seeds, laid.routes, null, 0, { time: step * 0.5, boardDay: 0.2, daysPerSecond: 0 }, heightAt);
    if (!st) continue;
    assert.ok(st.y >= 8.70, `vehicle never dips beneath bridge deck/embankment (x=${st.x.toFixed(2)}, y=${st.y.toFixed(2)})`);
    if (Math.abs(st.x) < 11) {
      assert.ok(Math.abs(st.z) <= 0.60, `vehicle centered over river bridge (x=${st.x.toFixed(2)}, z=${st.z.toFixed(2)})`);
      assert.ok(st.y >= 9.15, `vehicle rides on top of 9.2 m bridge planks over river (y=${st.y.toFixed(2)})`);
    }
  }
});

test('off-bridge elevated-river points are rejected by caravanHerdSeeds, caravanRiderWaySeeds, and caravanPeopleWaySeeds', () => {
  // Elevated river at x in [-10, +10] with wy = 6.6 m, carved bed = 5.1 m, dry banks = 8.6 m; NO bridge.
  const heightAt = (x, _z) => (Math.abs(x) <= 10 ? 5.1 : 8.6);
  const inlandWaterAt = (x, _z) => (Math.abs(x) <= 10 ? { wy: 6.6, depth: 1.5 } : null);
  const unbridged = [
    { key: 'wet-cart', mode: 'cart', good: 'ore', qty: 4, carts: 1, depart: 0, arrive: 2, points: [-80, 0, 25, 0] },
    { key: 'wet-rider', mode: 'rider', riders: 1, depart: 0, arrive: 2, points: [-80, 5, 25, 5] },
  ];

  const herdsOut = caravanHerdSeeds(unbridged, { x: 0, z: 0 }, [], { heightAt, inlandWaterAt });
  assert.ok(herdsOut.seeds.length > 0, 'longest dry bank run kept');
  // Every route point stored in herdsOut.routes must be strictly dry (not inside [-10, +10] river channel).
  let ptr = 0;
  while (ptr < herdsOut.routes.length) {
    const cnt = Math.round(herdsOut.routes[ptr + 2]);
    if (!(cnt >= 2)) break;
    for (let k = 0; k < cnt; k++) {
      const o = ptr + 4 + k * 4;
      const x = herdsOut.routes[o], z = herdsOut.routes[o + 1];
      const iw = inlandWaterAt(x, z);
      assert.ok(!iw || heightAt(x, z) >= iw.wy - 0.15, `route point (${x.toFixed(1)}, ${z.toFixed(1)}) must not lie in elevated river`);
    }
    ptr += 4 + cnt * 4;
  }

  const ridersOut = caravanRiderWaySeeds(unbridged, { x: 0, z: 0 }, [], { heightAt, inlandWaterAt });
  assert.equal(ridersOut.people, 1);
  for (let i = 0; i < ridersOut.samples.length; i += 4) {
    const x = ridersOut.samples[i], z = ridersOut.samples[i + 2];
    const iw = inlandWaterAt(x, z);
    assert.ok(!iw || heightAt(x, z) >= iw.wy - 0.15, `rider sample (${x.toFixed(1)}, ${z.toFixed(1)}) clear of elevated river`);
  }

  const peopleOut = caravanPeopleWaySeeds(unbridged, { x: 0, z: 0 }, [], { heightAt, inlandWaterAt });
  assert.equal(peopleOut.people, 2, '1 cart driver + 1 mounted rider kept on longest dry run');
});

test('caravanRiderWaySeeds packs onDeck via packRouteHalfWidthSlope on bridges and HERDS_STEP_WGSL guards bridges & storage limits', () => {
  const bridge = { x: 0, z: 0, ux: 1, uz: 0, length: 24, halfWidth: 1.6, deckY: 9.2, isStone: false, collapsed: false };
  const heightAt = (x) => (Math.abs(x) < 12 ? 5.1 : 8.9);
  const inlandWaterAt = (x) => (Math.abs(x) < 11 ? { wy: 6.6, depth: 1.5 } : null);
  const riders = caravanRiderWaySeeds(
    [{ key: 'bridge-envoy', mode: 'rider', riders: 1, depart: 0, arrive: 2, points: [-40, 1.5, 40, 1.5] }],
    { x: 0, z: 0 },
    [bridge],
    { heightAt, inlandWaterAt },
  );
  assert.equal(riders.people, 1);
  let onDeckSamples = 0;
  for (let i = 0; i < riders.samples.length; i += 4) {
    const x = riders.samples[i], y = riders.samples[i + 1], z = riders.samples[i + 2], rawW = riders.samples[i + 3];
    const [hw, _slope, onDeck] = unpackRouteHalfWidthSlope(rawW);
    if (Math.abs(x) < 10) {
      assert.equal(onDeck, true, `bridge rider sample at x=${x.toFixed(1)} packs onDeck=true`);
      assert.ok(y >= 9.15, `bridge rider sample stands on deck (${y.toFixed(2)} m)`);
      assert.ok(Math.abs(z) <= bridge.halfWidth, `bridge rider snapped inside rails (z=${z.toFixed(2)})`);
      assert.ok(hw <= bridge.halfWidth, `bridge halfWidth stays inside rails (${hw.toFixed(2)})`);
      onDeckSamples++;
    }
  }
  assert.ok(onDeckSamples >= 12, `multiple bridge samples packed with onDeck (${onDeckSamples})`);

  // Verify WGSL architectural invariants (Rule 2 + bridge clamping + no 0 <-> deckY mix + caravan pose publishing).
  assert.doesNotMatch(HERDS_STEP_WGSL, /\bdiscard\b/);
  assert.ok(countStorageBindings(HERDS_STEP_WGSL) <= 8, `HERDS_STEP_WGSL storage buffers <= 8 (${countStorageBindings(HERDS_STEP_WGSL)})`);
  assert.match(HERDS_STEP_WGSL, /let aOn = a\.w > 0\.25;/);
  assert.match(HERDS_STEP_WGSL, /let bOn = b\.w > 0\.25;/);
  assert.match(HERDS_STEP_WGSL, /streetMountOnDeck/);
  assert.match(HERDS_STEP_WGSL, /bridgeMaxLat/);
  assert.match(HERDS_STEP_WGSL, /WB_MOUNT_POSE_BASE \+ caravanWalkerIdx/);
});

test('cattle rest mesh has straightened neck (~0 deg yaw), uniform rigid-skull weights, and matches rebaked animal-continuum manifest', () => {
  const [, cattle] = getLivestockMeshes();
  assert.equal(cattle.name, 'cattle');
  const V = cattle.vertices.length / 8;
  assert.equal(cattle.indexCount / 3, 11980);

  let leftTip = null, rightTip = null, minY = Infinity;
  let muzzleSumX = 0, muzzleN = 0, skullMinPart = Infinity;
  for (let i = 0; i < V; i++) {
    const o = i * 8;
    const x = cattle.vertices[o], y = cattle.vertices[o + 1], z = cattle.vertices[o + 2], p = cattle.vertices[o + 6];
    if (y < minY) minY = y;
    if (y > 1.46) {
      if (x >= 0) { if (!leftTip || y > leftTip.y) leftTip = { x, y, z, p }; }
      else { if (!rightTip || y > rightTip.y) rightTip = { x, y, z, p }; }
    }
    if (z > 0.96 && y < 1.25) {
      muzzleSumX += x;
      muzzleN++;
      skullMinPart = Math.min(skullMinPart, p);
    }
    if (y > 1.40) skullMinPart = Math.min(skullMinPart, p);
  }
  assert.ok(leftTip && rightTip, 'both horn tips present');
  const hornYawDeg = Math.atan2(-(leftTip.z - rightTip.z), leftTip.x - rightTip.x) * (180 / Math.PI);
  assert.ok(Math.abs(hornYawDeg) < 1.5, `cattle horn axis straight at rest (${hornYawDeg.toFixed(2)} deg)`);
  assert.ok(Math.abs(leftTip.z - rightTip.z) < 0.02, `horn tips aligned in Z (${leftTip.z.toFixed(3)} vs ${rightTip.z.toFixed(3)})`);
  assert.ok(Math.abs(muzzleSumX / muzzleN) < 0.03, `cattle muzzle centered (${(muzzleSumX / muzzleN).toFixed(4)} m)`);
  assert.ok(skullMinPart >= 1.97, `rigid skull/horns/muzzle have uniform skin weight (${skullMinPart.toFixed(3)})`);
  assert.ok(Math.abs(minY) <= 0.005, `cattle hooves grounded at y=0 (${minY.toFixed(4)})`);

  // Verify animal-continuum manifest is valid and baked from this exact straightened cattle mesh.
  const manifest = JSON.parse(readFileSync(new URL('../assets/animal-continuum/manifest.json', import.meta.url), 'utf8'));
  validateAnimalContinuumManifest(manifest);
  const rig = Float32Array.from([...cattle.neckPivot, ANIMAL_CONTINUUM_GRAZE_PITCH[1], cattle.legY, cattle.frontZ, cattle.backZ, cattle.height]);
  const fp = createHash('sha256');
  for (const typed of [cattle.vertices, cattle.uvs, cattle.indices, rig]) {
    fp.update(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength));
  }
  assert.equal(manifest.types[1].fingerprint, fp.digest('hex'), 'animal-continuum cattle fingerprint matches straightened mesh');
});

test('caravanPeopleWaySeeds + mergeStreetPeople + buildStreetMountSeeds couple every ox-cart driver, drover, and road rider 1:1 with zero duplicate horses', () => {
  const list = [
    { key: 'ox-wine', mode: 'cart', good: 'wine', qty: 4, carts: 2, depart: 0, arrive: 3, points: [0, 0, 180, 20] },
    { key: 'silk-coach', mode: 'cart', good: 'silk', qty: 3, carts: 1, depart: 0, arrive: 3, points: [0, 30, 180, 50] },
    { key: 'sheep-drove', mode: 'cart', good: 'sheep', drove: true, qty: 8, carts: 1, depart: 0, arrive: 3, points: [0, 60, 180, 80] },
    { key: 'royal-envoy', mode: 'rider', riders: 2, depart: 0, arrive: 3, person: { id: 1850001, name: 'Correio Real #1', role: 'royal envoy' }, points: [0, 90, 180, 110] },
  ];
  const origin = { x: 50, z: -20 };
  const opts = { heightAt: () => 5.0 };

  const herds = caravanHerdSeeds(list, origin, null, opts);
  const people = caravanPeopleWaySeeds(list, origin, null, opts);
  // 2 carts + 1 coach + 1 drove = 4 walking drivers/drovers; 2 mounted riders -> 6 total caravan people.
  assert.equal(people.drivers, 4);
  assert.equal(people.riders, 2);
  assert.equal(people.people, 6);
  assert.equal(people.souls.length, 6);
  assert.equal(people.caravanLinkKeys.length, 6);

  // 1:1 bijection between caravanPeopleWaySeeds.caravanLinkKeys and caravanHerdSeeds.linkSlots!
  for (let i = 0; i < people.people; i++) {
    const key = people.caravanLinkKeys[i];
    assert.ok(herds.linkSlots.has(key), `linkKey ${key} exists in caravanHerdSeeds.linkSlots`);
    const u = new Uint32Array(people.walkers.buffer, people.walkers.byteOffset, people.walkers.length);
    const flags = u[i * WALKER_WORDS + 11];
    assert.ok((flags & CARAVAN_POSE_FLAG) !== 0, `walker ${i} carries CARAVAN_POSE_FLAG`);
    if (people.souls[i].mounted) {
      assert.ok((flags & STREET_MOUNT_FLAG) !== 0, `mounted rider ${i} carries STREET_MOUNT_FLAG`);
    } else {
      assert.equal(flags & STREET_MOUNT_FLAG, 0, `walking driver/drover ${i} does NOT carry STREET_MOUNT_FLAG`);
    }
  }

  // Merge with a synthetic town streets crowd containing 1 urban mounted rider + 1 pedestrian.
  const townBuf = new ArrayBuffer(2 * WALKER_WORDS * 4);
  const townF = new Float32Array(townBuf), townU = new Uint32Array(townBuf);
  townU[0] = 0; townU[1] = 3; townF[3] = 2.6; townF[8] = 2.5; townF[9] = 0.9; townU[11] = 2 | 4 | STREET_MOUNT_FLAG;
  townU[12] = 0; townU[13] = 3; townF[15] = 1.2; townF[20] = 2.5; townF[21] = 0.9; townU[23] = 2 | 4;
  const townStreets = {
    window: { x: 0, z: 0, span: 100 },
    samples: new Float32Array([0, 4, 0, packRouteHalfWidthSlope(1, 0, false), 1.25, 4, 0, 1, 2.5, 4, 0, 1]),
    walkers: townF,
    people: 2,
    souls: [{ id: 1, name: 'Urban Rider', mounted: true }, { id: 2, name: 'Urban Walker' }],
  };

  const merged = mergeStreetPeople(townStreets, people);
  assert.equal(merged.people, 8);
  assert.deepEqual(merged.window, townStreets.window, 'preserves town street metadata');
  // Caravan people prepended at indices 0..5; urban walkers shifted to 6..7 with rebased sample offsets.
  const mergedU = new Uint32Array(merged.walkers.buffer, merged.walkers.byteOffset, merged.walkers.length);
  const caravanSampleCount = people.samples.length / 4;
  assert.equal(mergedU[6 * WALKER_WORDS], caravanSampleCount, 'urban walker 0 sample offset rebased');
  assert.equal(mergedU[7 * WALKER_WORDS], caravanSampleCount, 'urban walker 1 sample offset rebased');

  // buildStreetMountSeeds must spawn ONLY 1 urban mount (NOT duplicate horses for the 2 caravan riders!)
  // and return all 6 caravanLinks for GPU pose locking.
  const mounts = buildStreetMountSeeds(merged, { indigenous: false });
  assert.equal(mounts.count, 1, 'only the 1 urban mounted walker spawns a streetMount horse (zero duplicate road horses)');
  assert.deepEqual(mounts.walkerIndices, [6]);
  assert.equal(mounts.caravanLinks.length, 6, 'all 6 caravan drivers/drovers/riders linked');
  assert.deepEqual(mounts.caravanLinks.map((l) => l.walkerIdx), [0, 1, 2, 3, 4, 5]);

  // Verify CPU evaluateHerdStateAt unpacks walkerIdx-stamped phase identically to unstamped phase.
  const stampedSeeds = new Float32Array(herds.seeds);
  const slot0 = herds.linkSlots.get(mounts.caravanLinks[0].linkKey);
  const rawPhase = stampedSeeds[slot0 * HERD_SEED_FLOATS + 3];
  stampedSeeds[slot0 * HERD_SEED_FLOATS + 3] = (mounts.caravanLinks[0].walkerIdx + 1) * 2 + rawPhase;
  const stPlain = evaluateHerdStateAt(herds.seeds, herds.routes, null, slot0, { time: 18, boardDay: 0.5, daysPerSecond: 0 }, () => 5.0);
  const stStamped = evaluateHerdStateAt(stampedSeeds, herds.routes, null, slot0, { time: 18, boardDay: 0.5, daysPerSecond: 0 }, () => 5.0);
  assert.ok(stPlain && stStamped);
  assert.ok(Math.abs(stPlain.x - stStamped.x) < 1e-4 && Math.abs(stPlain.z - stStamped.z) < 1e-4, 'walkerIdx phase packing preserves exact motion');

  // Pre-contact Indigenous realms emit zero European caravan drivers/riders.
  const ind = caravanPeopleWaySeeds(list, origin, null, { ...opts, indigenous: true });
  assert.equal(ind.people, 0);
  assert.equal(ind.drivers, 0);
  assert.equal(ind.riders, 0);
});

test('shared caravan route cache reuses sanitized bridge routes across herd & people seeds and invalidates on bridge collapse', () => {
  const bridge = {
    x: 0, z: 0, ux: 1, uz: 0, length: 24, halfWidth: 1.8, deckY: 9.2, isStone: false, collapsed: false,
    ramps: { neg: { run: 2.5, drop: 0.4 }, pos: { run: 2.5, drop: 0.4 } },
  };
  const bridges = [bridge];
  let heightCalls = 0, waterCalls = 0;
  const heightAt = (x) => { heightCalls++; return Math.abs(x) < 11 ? 5.0 : 8.9; };
  const inlandWaterAt = (x) => { waterCalls++; return Math.abs(x) < 10 ? { wy: 6.6, depth: 1.6 } : null; };
  const road = [
    { key: 'cache-cart-1', mode: 'cart', good: 'wine', qty: 4, carts: 1, depart: 0, arrive: 4, points: [-60, 0.4, 60, 0.4] },
    { key: 'cache-cart-2', mode: 'cart', good: 'grain', qty: 4, carts: 1, depart: 0, arrive: 4, points: [-60, 0.4, 60, 0.4] },
  ];

  const h1 = caravanHerdSeeds(road, { x: 0, z: 0 }, bridges, { heightAt, inlandWaterAt });
  const hWater = waterCalls;
  const hHeight = heightCalls;
  assert.ok(h1.routes[3] > 110, `intact bridge crosses full 120 m road (${h1.routes[3].toFixed(1)} m)`);

  // Second call via caravanPeopleWaySeeds reuses sanitized route (0 inlandWaterAt calls) and emits compact 2-anchor samples.
  const p1 = caravanPeopleWaySeeds(road, { x: 0, z: 0 }, bridges, { heightAt, inlandWaterAt, indigenous: false });
  assert.equal(p1.people, 2);
  assert.equal(waterCalls, hWater, 'caravanPeopleWaySeeds hits sanitized route cache with 0 extra inlandWaterAt calls');
  assert.equal(heightCalls - hHeight, 2, 'caravanPeopleWaySeeds samples only 2 compact route anchors per unique road');
  assert.equal(p1.samples.length / 4, 2, 'shared unique road emits exactly 2 valid route samples');
  const pU32 = new Uint32Array(p1.walkers.buffer, p1.walkers.byteOffset, p1.walkers.length);
  for (let i = 0; i < p1.people; i++) {
    assert.equal(pU32[i * WALKER_WORDS], 0, `walker ${i} references shared anchor offset 0`);
    assert.equal(pU32[i * WALKER_WORDS + 1], 2, `walker ${i} satisfies TOWNSFOLK_WALK count >= 2 invariant`);
  }

  // Collapsing the bridge in place invalidates the shared cache and truncates both herd & people routes before the broken span!
  bridge.collapsed = true;
  const hCollapsed = caravanHerdSeeds(road, { x: 0, z: 0 }, bridges, { heightAt, inlandWaterAt });
  const pCollapsed = caravanPeopleWaySeeds(road, { x: 0, z: 0 }, bridges, { heightAt, inlandWaterAt, indigenous: false });
  assert.ok(hCollapsed.routes[3] < 60, `collapsed bridge invalidates cache and truncates route (${hCollapsed.routes[3].toFixed(1)} m)`);
  assert.equal(pCollapsed.people, 2);
  assert.ok(pCollapsed.walkers[8] < 60, `people walker route length reflects truncated bridge (${pCollapsed.walkers[8].toFixed(1)} m)`);
});
