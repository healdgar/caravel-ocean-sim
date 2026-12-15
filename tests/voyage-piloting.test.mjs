import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  planPortDepartureRoute,
  suggestSeaRoomHeading,
  suggestLandfallApproachCourse,
} from '../js/voyage-piloting.js';
import {
  createSeaWatchTracker,
  buildHailSeaRumorOutcome,
  formatSightCelebration,
} from '../js/voyage-watch.js';
import { createCoastlineIndex, destinationPoint } from '../js/voyage/landfall-approach.js';
import { HISTORICAL_COLONIAL_PORTS } from '../js/coastal-world.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';

const landRings = JSON.parse(fs.readFileSync(new URL('../assets/world/land.json', import.meta.url), 'utf8'));
const coastIndex = createCoastlineIndex(landRings);
const LISBON = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
const FUNCHAL = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'funchal');
const SEVILLE = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'seville');
const CADIZ = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'cadiz');

test('planPortDepartureRoute routes Lisbon -> Funchal clear of the Tagus south bank via an offing waypoint', () => {
  // Simulate live 3D Tagus south bank blocking SW (228°) within 4 km while W (255°..280°) stays deep water.
  const mockTerrain = {
    height(x, z) {
      const brg = ((Math.atan2(x, -z) * 180) / Math.PI + 360) % 360;
      const d = Math.hypot(x, z);
      // South bank of Tagus (Almada / Caparica) sits 130°..240° beyond 2.4 km.
      if (d > 2400 && brg >= 120 && brg <= 240) return 18;
      // North bank (Lisbon / Cascais) sits 285°..80° beyond 1.2 km.
      if (d > 1200 && (brg >= 285 || brg <= 80)) return 25;
      return -22;
    },
    coverageAt: () => 'known',
  };
  const route = planPortDepartureRoute({
    fromPos: { lat: LISBON.latitude, lon: LISBON.longitude },
    destination: { lat: FUNCHAL.latitude, lon: FUNCHAL.longitude, name: FUNCHAL.name },
    originPort: LISBON,
    coastIndex,
    terrain: mockTerrain,
    boat: { x: 0, z: 0 },
  });
  assert.ok(route, 'returns a route');
  assert.equal(route.needsOffing, true, 'Lisbon estuary departure inserts an offing waypoint');
  assert.equal(route.waypoints.length, 2);
  assert.match(route.offingWaypoint.name, /Off Lisbon Bar/i);
  assert.ok(route.courseTrue >= 242 && route.courseTrue <= 284, `Leg 1 should steer WSW/W out the Tagus, got ${route.courseTrue.toFixed(1)}°`);
  assert.equal(coastIndex.isLand(route.offingWaypoint.lat, route.offingWaypoint.lon), false, 'offing waypoint lies in open sea');
  // Verify Leg 2 from the offing waypoint to Funchal does not cross land.
  for (let d = 2; d <= 60; d += 4) {
    const pt = destinationPoint(route.offingWaypoint.lat, route.offingWaypoint.lon, route.leg2CourseTrue, d);
    assert.equal(coastIndex.isLand(pt.lat, pt.lon), false, `Leg 2 at ${d} km must stay in open sea`);
  }
});

test('planPortDepartureRoute stays direct when already in open Atlantic with clear sea ahead', () => {
  const route = planPortDepartureRoute({
    fromPos: { lat: 36.5, lon: -13.0 },
    destination: { lat: FUNCHAL.latitude, lon: FUNCHAL.longitude, name: FUNCHAL.name },
    originPort: null,
    coastIndex,
  });
  assert.equal(route.needsOffing, false);
  assert.equal(route.waypoints.length, 1);
  assert.equal(route.waypoints[0].name, FUNCHAL.name);
});

test('suggestSeaRoomHeading identifies deep open channel away from a blocking shoal', () => {
  const mockTerrain = {
    height(x, z) {
      const brg = ((Math.atan2(x, -z) * 180) / Math.PI + 360) % 360;
      const d = Math.hypot(x, z);
      // Shoal bank across S..SW (150°..240°), open sea West (255°..295°).
      if (d > 600 && brg >= 140 && brg <= 242) return -1.5;
      if (d > 800 && (brg >= 305 || brg <= 95)) return 10;
      return -28;
    },
    coverageAt: () => 'known',
  };
  const advice = suggestSeaRoomHeading({
    boat: { x: 0, z: 0 },
    terrain: mockTerrain,
    coastIndex,
    fromPos: { lat: LISBON.latitude, lon: LISBON.longitude },
    headingDeg: 225,
    destination: { lat: FUNCHAL.latitude, lon: FUNCHAL.longitude },
    variation: 10,
  });
  assert.ok(advice.courseTrue >= 245 && advice.courseTrue <= 300, `expected westward clear channel, got ${advice.courseTrue}°`);
  assert.ok(advice.clear3DM >= 2500);
  assert.ok(advice.compassName.length > 0);
});

test('suggestLandfallApproachCourse steers toward plotted harbour rather than northern cliffs', () => {
  // Ship approaches Madeira from NE at dawn, 30 km north-east of Funchal.
  const approach = suggestLandfallApproachCourse({
    fromPos: { lat: 32.92, lon: -16.62 },
    sightingBearing: 190,
    destination: { lat: FUNCHAL.latitude, lon: FUNCHAL.longitude, name: FUNCHAL.name },
    coastIndex,
  });
  assert.equal(approach.guidedToPort, true);
  assert.match(approach.label, /Funchal/i);
  assert.ok(approach.courseTrue >= 195 && approach.courseTrue <= 260, `expected course shaped toward Funchal, got ${approach.courseTrue.toFixed(1)}°`);
});

test('createSeaWatchTracker alerts on unannounced nearby 3D sail and enforces per-ship cooldown', () => {
  const tracker = createSeaWatchTracker({ cooldownMs: 60000, detectRangeM: 1200 });
  const playerBoat = { x: 0, z: 0, heading: 225 };
  const voyage = { passive: false, variation: 8, interrupt: null };
  const passing = {
    dormantEncounter: false,
    faction: 'friendly',
    boat: { x: 420, z: 260, showProw: true, shipName: 'San Nicolás', colors: 'castile', damage: { sunk: false } },
  };
  const call1 = tracker.pollNearbySail({
    boat: playerBoat,
    voyage,
    vessels: [{ boat: playerBoat }, passing],
    nowMs: 1000,
  });
  assert.ok(call1, 'raises Sail ho! for 494 m passing caravel');
  assert.equal(call1.type, 'sail');
  assert.match(call1.text, /San Nicolás/);
  assert.ok(call1.choices.some((c) => c.id === 'hail'));
  assert.ok(call1.choices.some((c) => c.id === 'spyglass'));

  // Does not immediately re-alert the same ship inside cooldown.
  const call2 = tracker.pollNearbySail({
    boat: playerBoat,
    voyage,
    vessels: [{ boat: playerBoat }, passing],
    nowMs: 15000,
  });
  assert.equal(call2, null);
});

test('buildHailSeaRumorOutcome tightens DR uncertainty and extracts overseas trade rumours', () => {
  const voyage = {
    dateMs: Date.UTC(1550, 2, 26),
    latUncNm: 18,
    lonUncNm: 26,
    true: { lat: 35.0, lon: -14.0 },
    dr: { lat: 35.3, lon: -14.6 },
  };
  const out = buildHailSeaRumorOutcome({
    intelPacket: { shipName: 'San Nicolás', originPort: { id: 'lisbon', name: 'Lisboa' }, destPort: { id: 'funchal', name: 'Funchal' } },
    voyage,
    ports: [LISBON, FUNCHAL, SEVILLE, CADIZ],
    era: NEW_WORLD_ERA,
  });
  assert.equal(out.drTightened, true);
  assert.ok(voyage.lonUncNm < 20, 'reconciling with passing ship narrows longitude drift');
  assert.ok(out.rumors.length >= 1, 'extracts real overseas price rumour');
  assert.match(out.summary, /San Nicolás/);

  const sightMsg = formatSightCelebration({
    sightRes: { ok: true, kind: 'polaris', lat: 34.8, latUncNm: 6 },
    firstMateName: 'Nuno Cerieiro',
  });
  assert.match(sightMsg, /Nuno Cerieiro.*Polaris/);
});
