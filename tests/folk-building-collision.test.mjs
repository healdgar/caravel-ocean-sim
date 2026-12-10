// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Architectural regression audit: villagers, mounted street riders, road caravans/wagons/envoys,
// and armies must path around real 3D city buildings, church towers, bastions, and closed walls
// (while passing freely through open city gate archways and over bridges/quays), and GPU steering
// must stay strictly within each sample's physical wall-to-wall clearance.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { openBoard } from '../scripts/board-host.mjs';
import { BAKED_BOARDS } from '../js/board-model.js';
import { oldWorldCountry, registerBakedBoard } from '../js/old-world.js';
import { terrainSurfaceSample } from '../js/terrain-model.js';
import {
  CITY_BUILDING_TYPES, CITY_GATE, CITY_TYPE, CITY_TYPED_FLOATS,
  cityFamilyOf, cityTypeGroundSolids, compileCityBuildingTypes, pointInGroundSolid,
} from '../js/old-world-buildings.js';
import { buildCityTypeGeometry } from '../js/coastal-world.js';
import { createCityTargets } from '../js/city-targets.js';
import { boardFolkStreets } from '../js/board-folk.js';
import {
  WALKER_VENDOR_FLAG, WALKER_WORDS, bridgeSurfaceAt,
  detourPolylineAroundSolids, townSolids, unpackRouteHalfWidthSlope,
} from '../js/town-streets.js';
import { caravanHerdSeeds, caravanPeopleWaySeeds } from '../js/herds.js';
import { historicalStreetHalfWidth } from '../js/old-world-board.js';
import { applyGroundingImpactDamage, applyShipCollisionDamage, applyShipImpactDamage, createVesselDamageState } from '../js/gunnery-control.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';
import { HERDS_STEP_WGSL } from '../js/wgsl/herds.js';

function loadBoardCity(boardKey, gridN = 257) {
  const baked = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS[boardKey], import.meta.url), 'utf8'));
  registerBakedBoard(baked);
  const sN = Math.round(Math.sqrt(baked.survey.length));
  const heights = new Float32Array(gridN * gridN);
  for (let j = 0; j < gridN; j++) {
    const sy = (j / (gridN - 1)) * (sN - 1), y0 = Math.min(sN - 2, Math.floor(sy)), ty = sy - y0;
    for (let i = 0; i < gridN; i++) {
      const sx = (i / (gridN - 1)) * (sN - 1), x0 = Math.min(sN - 2, Math.floor(sx)), tx = sx - x0;
      const a = baked.survey[y0 * sN + x0], b = baked.survey[y0 * sN + x0 + 1];
      const c = baked.survey[(y0 + 1) * sN + x0], d = baked.survey[(y0 + 1) * sN + x0 + 1];
      heights[j * gridN + i] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  const region = { ...baked.region, size: gridN, year: baked.year ?? 1550 };
  const port = { id: boardKey, center: { x: 0, z: -30 }, clearRadius: 150, instances: [] };
  const country = oldWorldCountry(region, heights, port);
  port.waterfront = country.waterfront;
  port.furniture = country.furniture;
  port.city = country.plan;
  const heightAt = (x, z) => terrainSurfaceSample(heights, x, z, region);
  return { baked, region, heights, port, country, heightAt };
}

test('exact 2D ground solids keep city gate archways & walkable decks open while blocking piers, churches, bastions, and houses', () => {
  // 1. City gate: open central archway, solid piers on left and right.
  const gateSolid = cityTypeGroundSolids(CITY_TYPE.GATE);
  assert.equal(gateSolid.shapes.length, 2, 'gate has exactly two solid piers');
  const inGate = (lx, lz, m = 0.35) => gateSolid.shapes.some((sh) => pointInGroundSolid(sh, lx, lz, m));
  assert.equal(inGate(0, 0, 0.35), false, 'center of city gate archway is open for walkers, horses, and carts');
  assert.equal(inGate(2.0, 0, 0.35), false, 'inner lane inside 5.8 m archway is clear');
  assert.equal(inGate(-CITY_GATE.span * 0.5 + 0.5, 0, 0.35), true, 'left stone gate pier is solid');
  assert.equal(inGate(CITY_GATE.span * 0.5 - 0.5, 0, 0.35), true, 'right stone gate pier is solid');

  // 2. Walkable waterfront decks & bridges never block walking.
  for (const key of ['QUAY', 'QUAY_ARCH', 'QUAY_TURN', 'PIER', 'WHARF', 'FOOTBRIDGE', 'STONE_BRIDGE']) {
    assert.equal(cityTypeGroundSolids(CITY_TYPE[key]).shapes.length, 0, `${key} is walkable / passable`);
  }

  // 3. Great church includes both nave AND both protruding bell towers.
  const churchSolid = cityTypeGroundSolids(CITY_TYPE.CHURCH_GREAT);
  assert.equal(churchSolid.shapes.length, 3, 'great church has nave + 2 bell towers');
  const T = CITY_BUILDING_TYPES[CITY_TYPE.CHURCH_GREAT];
  const inChurch = (lx, lz) => churchSolid.shapes.some((sh) => pointInGroundSolid(sh, lx, lz, 0));
  assert.equal(inChurch(0, 0), true, 'church nave center is solid');
  assert.equal(inChurch(T.width * 0.5 + 2.0, -T.length * 0.5 + 2.5), true, 'right bell tower is solid');
  assert.equal(inChurch(-(T.width * 0.5 + 2.0), -T.length * 0.5 + 2.5), true, 'left bell tower is solid');

  // 4. cityTargets.inside & townSolids agree on gate archways vs solid piers in a synthetic city.
  const typed = new Float32Array([
    100, 2, 100, 0, 0.9, // GATE at (100, 100)
    130, 2, 100, 0, 0.5, // HOUSE at (130, 100)
  ]);
  const typedTypes = new Uint32Array([CITY_TYPE.GATE, CITY_TYPE.HOUSE_EAVES]);
  const city = { typed, typedTypes, typedCount: 2, typedBlocks: new Uint32Array([0, 1, 1, 1]) };
  const types = compileCityBuildingTypes(buildCityTypeGeometry);
  const targets = createCityTargets({ city, types: (id) => types[id], port: { instances: [] } });
  const solids = townSolids({ waterfront: [], city }, 0.8, { cityMargin: 0.35 });

  assert.equal(targets.inside(100, 100, 0.35), false, 'cityTargets.inside keeps gate archway open');
  assert.equal(solids(100, 100), false, 'townSolids keeps gate archway open');
  assert.equal(targets.inside(100 + 3.5, 100, 0.35), true, 'cityTargets.inside blocks gate pier');
  assert.equal(solids(100 + 3.5, 100), true, 'townSolids blocks gate pier');
  assert.equal(targets.inside(130, 100, 0.35), true, 'cityTargets.inside blocks house interior');
  assert.equal(solids(130, 100), true, 'townSolids blocks house interior');
  assert.ok(solids.hasCity && solids.near(130, 100, 12).length >= 1, 'townSolids exposes .near() for armies');
  assert.ok(solids.hitAt(130, 100)?.pen > 0, 'townSolids exposes .hitAt() outward normal');
});

test('Lisbon live villagers, street mounts, and road caravans/riders have 0% building/wall clipping', { timeout: 120000 }, async (t) => {
  const { baked, region, port, country, heightAt } = loadBoardCity('lisbon:1550', 257);
  const world = new Uint8Array(readFileSync(new URL('../assets/boards/lisbon-1550.world', import.meta.url)));
  const model = await openBoard(baked.request, { world });
  t.after(() => model.close());

  const [plan, carAns] = await Promise.all([
    model.hook('folk', 'all', { focus: { x: 0, z: 0 }, most: 160, others: 0 }),
    model.hook('caravans'),
  ]);

  const folkSolids = townSolids(port, 0.8, { cityMargin: 0.35 });
  assert.ok(folkSolids.hasCity && folkSolids.cityCount > 1000, 'Lisbon city buildings indexed in townSolids');

  const bridgeAt = (px, pz) => bridgeSurfaceAt(px, pz, country.bridges, { captureMargin: 1.8 });
  const streets = boardFolkStreets({
    plan, origin: region, heightAt, bridgeAt, furniture: port.furniture, blocked: folkSolids,
  });

  const wU32 = new Uint32Array(streets.walkers.buffer, streets.walkers.byteOffset, streets.walkers.length);
  let walkers = 0, mounted = 0, totalSamples = 0, totalLen = 0;
  let centerHits = 0, vertexLateralHits = 0, midpointLateralHits = 0;

  for (let i = 0; i < streets.people; i++) {
    const at = i * WALKER_WORDS;
    const flags = wU32[at + 11];
    if ((flags & WALKER_VENDOR_FLAG) !== 0) continue;
    walkers++;
    const isMount = (flags & 16) !== 0;
    if (isMount) mounted++;
    const first = wU32[at], count = wU32[at + 1];
    totalLen += streets.walkers[at + 8];
    const ex = isMount ? 0.20 : 0;

    for (let k = 0; k < count; k++) {
      totalSamples++;
      const so = (first + k) * 4;
      const x = streets.samples[so], z = streets.samples[so + 2];
      const [hw, _sl, onDeck] = unpackRouteHalfWidthSlope(streets.samples[so + 3]);
      if (!onDeck && folkSolids(x, z, ex)) centerHits++;
      if (hw > 0.01 && !onDeck) {
        const i0 = Math.max(0, k - 2), i1 = Math.min(count - 1, k + 3);
        const dx = streets.samples[(first + i1) * 4] - streets.samples[(first + i0) * 4];
        const dz = streets.samples[(first + i1) * 4 + 2] - streets.samples[(first + i0) * 4 + 2];
        const len = Math.hypot(dx, dz) || 1;
        const rx = dz / len, rz = -dx / len;
        if (folkSolids(x + rx * hw, z + rz * hw, ex) || folkSolids(x - rx * hw, z - rz * hw, ex)) vertexLateralHits++;
        if (k + 1 < count) {
          const so1 = (first + k + 1) * 4;
          const mx = 0.5 * (x + streets.samples[so1]), mz = 0.5 * (z + streets.samples[so1 + 2]);
          const [hw1, _sl1, onDeck1] = unpackRouteHalfWidthSlope(streets.samples[so1 + 3]);
          if (!onDeck1) {
            const mhw = 0.5 * (hw + hw1);
            const j0 = Math.max(0, k - 1), j1 = Math.min(count - 1, k + 4);
            const dx1 = streets.samples[(first + j1) * 4] - streets.samples[(first + j0) * 4];
            const dz1 = streets.samples[(first + j1) * 4 + 2] - streets.samples[(first + j0) * 4 + 2];
            const mdx = 0.5 * (dx + dx1), mdz = 0.5 * (dz + dz1), mlen = Math.hypot(mdx, mdz) || 1;
            const mrx = mdz / mlen, mrz = -mdx / mlen;
            if (folkSolids(mx + mrx * mhw, mz + mrz * mhw, ex) || folkSolids(mx - mrx * mhw, mz - mrz * mhw, ex)) midpointLateralHits++;
          }
        }
      }
    }
  }

  assert.ok(walkers >= 120, `expected >= 120 Lisbon walkers, got ${walkers}`);
  assert.ok(mounted >= 6, `expected >= 6 mounted street riders, got ${mounted}`);
  assert.ok(totalLen / walkers >= 180, `mean route length should stay substantial (got ${(totalLen / walkers).toFixed(1)} m)`);
  assert.equal(centerHits, 0, `expected 0 walker/rider centerline building hits across ${totalSamples} samples`);
  assert.equal(vertexLateralHits, 0, `expected 0 walker/rider vertex lateral wall hits across ${totalSamples} samples`);
  assert.equal(midpointLateralHits, 0, `expected 0 walker/rider GPU midpoint lateral wall hits across ${totalSamples} samples`);

  // Road caravans, wagons, and mounted road riders: 0% building/bastion/cathedral/wall hits.
  const carSolids = townSolids(port, 0.8, { cityMargin: 0.55 });
  const combinedRoad = [...(carAns.list || []), ...(carAns.riders || [])];
  const carSeeds = caravanHerdSeeds(combinedRoad, region, country.bridges, {
    heightAt, bridgeAt, furniture: port.furniture, solids: carSolids,
  });
  const carPeople = caravanPeopleWaySeeds(combinedRoad, region, country.bridges, {
    heightAt, bridgeAt, furniture: port.furniture, solids: carSolids, indigenous: false,
  });

  let carRoutes = 0, carPts = 0, carHits = 0;
  let off = 0;
  while (off + 4 <= carSeeds.routes.length) {
    const nPts = Math.round(carSeeds.routes[off + 2]);
    if (!(nPts >= 2) || off + 4 + nPts * 4 > carSeeds.routes.length) break;
    carRoutes++;
    for (let k = 0; k < nPts; k++) {
      const po = off + 4 + k * 4;
      const x = carSeeds.routes[po], z = carSeeds.routes[po + 1], deckY = carSeeds.routes[po + 3];
      carPts++;
      if (deckY <= 0.25 && carSolids(x, z, 0)) carHits++;
    }
    off += 4 + nPts * 4;
  }
  assert.ok(carRoutes >= 10 && carPts >= 500, `expected emitted Lisbon caravan routes (got ${carRoutes} routes, ${carPts} pts)`);
  assert.equal(carHits, 0, `expected 0 caravan/wagon/road-rider building hits across ${carPts} points`);
  for (const key of carPeople.caravanLinkKeys) {
    assert.ok(carSeeds.linkSlots.has(key), `caravan walker linkKey ${key} stays 1:1 coupled with caravanHerdSeeds`);
  }
});

test('detourPolylineAroundSolids routes straight cross-village chords cleanly around 3D houses without clipping', () => {
  const { region, port, country, heightAt } = loadBoardCity('porto:1550', 129);
  const solids = townSolids(port, 0.8, { cityMargin: 0.35 });
  assert.ok(solids.hasCity && solids.cityCount > 200, 'Porto buildings indexed in townSolids');

  // Pick real houses in Porto and draw straight 50 m chords through them (skipping chords that cross closed city walls).
  const typed = country.plan.typed, kinds = country.plan.typedTypes;
  const wallTypes = new Set(['CURTAIN', 'BASTION', 'CORNER_BASTION', 'TOWER', 'GUN_TOWER_ROUND', 'KEEP']);
  const crossesWall = (ax, az, bx, bz) => {
    for (let k = 0; k < country.plan.typedCount; k++) {
      if (!wallTypes.has(cityFamilyOf(kinds[k]).key)) continue;
      const wx = typed[k * CITY_TYPED_FLOATS], wz = typed[k * CITY_TYPED_FLOATS + 2];
      const t = Math.max(0, Math.min(1, ((wx - ax) * (bx - ax) + (wz - az) * (bz - az)) / (((bx - ax) ** 2 + (bz - az) ** 2) || 1)));
      if (Math.hypot(ax + (bx - ax) * t - wx, az + (bz - az) * t - wz) < 12) return true;
    }
    return false;
  };
  let tested = 0;
  for (let idx = 0; idx < country.plan.typedCount && tested < 6; idx++) {
    if (cityFamilyOf(kinds[idx]).key !== 'HOUSE') continue;
    const o = idx * CITY_TYPED_FLOATS;
    const hx = typed[o], hz = typed[o + 2];
    const a = [hx - 28, hz], b = [hx + 28, hz];
    if (solids(a[0], a[1]) || solids(b[0], b[1]) || heightAt(a[0], a[1]) < 1.0 || heightAt(b[0], b[1]) < 1.0) continue;
    if (crossesWall(a[0], a[1], b[0], b[1])) continue;
    const det = detourPolylineAroundSolids([a, b], solids, {
      isWetOrBlocked: (x, z) => heightAt(x, z) < 0.35,
      exitTermini: true,
      padM: 42,
    });
    assert.ok(det.length >= 3, 'detour bends around intervening house(s)');
    for (let k = 0; k < det.length; k++) {
      assert.equal(solids(det[k][0], det[k][1]), false, `detour vertex ${k} stays outside buildings`);
    }
    tested++;
  }
  assert.ok(tested >= 5, `tested ${tested} real cross-house detours on Porto`);
});

test('GPU steering shaders strictly bound lateral avoidance to physical halfW without arbitrary 4.6 m / 5.6 m wall expansion', () => {
  assert.doesNotMatch(TOWNSFOLK_WALK, /select\(halfW,4\.6,sawStatic\)/, 'pedestrian GPU steering never expands to 4.6 m through walls');
  assert.match(TOWNSFOLK_WALK, /let maxLat=select\(halfW,max\(0\.0,halfW-0\.06\),onRigidDeck\);/);
  assert.match(TOWNSFOLK_WALK, /let latBound=maxLat;/);

  assert.doesNotMatch(HERDS_STEP_WGSL, /select\(0\.55,\s*5\.6,\s*sawStatic\)/, 'mounted horse GPU steering never expands to 5.6 m through walls');
  assert.match(HERDS_STEP_WGSL, /let latBound = maxLat;/);
});

test('boat grounding and dock/ship collisions do not trigger combatHits, Battle Quarters, or cannon aiming arcs', () => {
  const mkBoat = () => ({
    length: 22, beam: 6.4, draft: 2.2, x: 0, z: 0, heave: 0, heading: 0, pitch: 0, roll: 0,
    hydrodynamics: { mass: 120000, draft: 2.2 },
    modelId: 'nina',
  });
  const grounded = mkBoat();
  createVesselDamageState(grounded);
  applyGroundingImpactDamage(grounded, {
    substrate: 'rock', impactSpeed: 4.0, penetration: 0.6,
    localPosition: [0, -1.0, -8], position: [0, -1.0, -8], normal: [0, 0.5, 1],
  });
  assert.ok(grounded.damage.hits > 0 && grounded.damage.groundingHits > 0, 'grounding records structural damage');
  assert.equal(grounded.damage.combatHits, 0, 'grounding must NEVER increment combatHits');

  const collided = mkBoat();
  createVesselDamageState(collided);
  applyShipCollisionDamage(collided, mkBoat(), {
    energy: 250000, impactSpeed: 4.5, penetration: 0.5,
    position: [2.8, 0.4, -3.0], localPosition: [2.8, 0.4, -3.0], surfacePosition: [2.8, 0.4, -3.0], normal: [1, 0, 0],
  });
  assert.ok(collided.damage.hits > 0 && collided.damage.collisionHits > 0, 'collision records structural damage');
  assert.equal(collided.damage.combatHits, 0, 'ship/dock collision must NEVER increment combatHits');

  const shot = mkBoat();
  createVesselDamageState(shot);
  applyShipImpactDamage(shot, {
    hitZone: 'hull', ammo: 'round', energy: 180000,
    localPosition: [2.8, 0.8, 0], worldPosition: [2.8, 0.8, 0], velocity: [-180, 0, 0],
  });
  assert.equal(shot.damage.combatHits, 1, 'real cannonfire increments combatHits');

  const controlsSrc = readFileSync(new URL('../js/controls.js', import.meta.url), 'utf8');
  assert.match(controlsSrc, /boat\.damage\?\.combatHits\?\?0\)>0/, 'Battle Quarters / aim arcs gate on combatHits, not raw hits');
  assert.doesNotMatch(controlsSrc, /if\(\(boat\.damage\?\.hits\?\?0\)>0\)return true;/, 'raw grounding/crash damage.hits no longer triggers Battle Quarters');
});

test('1550 historical street hierarchy keeps alleys & residential lanes narrow while boosting urban housing density', () => {
  assert.ok(historicalStreetHalfWidth('alley', 1.5, true) <= 1.05, 'medieval alleys stay <= 2.1 m wide');
  assert.ok(historicalStreetHalfWidth('lane', 1.3, true) <= 1.15, 'medieval closes stay <= 2.3 m wide');
  assert.ok(historicalStreetHalfWidth('lane', 2.75, true) <= 1.85, 'residential lanes stay <= 3.7 m wide');
  assert.ok(historicalStreetHalfWidth('grid', 3.5, true) <= 2.35, 'urban grid streets stay <= 4.7 m wide');
  assert.ok(historicalStreetHalfWidth('road', 4.0, true) <= 2.85, 'urban main roads stay <= 5.7 m wide');
  assert.ok(historicalStreetHalfWidth('mstreet', 9.0, true) <= 5.0, 'market streets stay <= 10 m wide');
});
