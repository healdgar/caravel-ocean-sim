// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  isFreeWarpAllowed,
  parseLatLon,
  formatWarpLatLon,
  buildWarpGazetteer,
  searchLocalPlaces,
  geocodePlaceOnline,
  pointInLandRings,
  probeRealDemWater,
  resolveWaterWarpTarget,
  resolveWarpQuery,
  buildWarpURL,
} from '../js/warp.js';
import { snapCoordinateToCoastlineRings } from '../js/coastal-world.js';

const REAL_WORLD_RINGS = JSON.parse(fs.readFileSync(new URL('../assets/world/land.json', import.meta.url), 'utf8'));

function encodeTerrariumPixel(elevM) {
  const v = Math.max(0, Math.min(65535.996, elevM + 32768));
  const r = Math.floor(v / 256);
  const g = Math.floor(v - r * 256);
  const b = Math.round((v - r * 256 - g) * 256) & 255;
  return [r, g, b, 255];
}

function makeConstantTerrariumTile(elevM) {
  const rgba = new Uint8ClampedArray(256 * 256 * 4);
  const [r, g, b, a] = encodeTerrariumPixel(elevM);
  for (let i = 0; i < 256 * 256; i++) {
    const k = i * 4;
    rgba[k] = r; rgba[k + 1] = g; rgba[k + 2] = b; rgba[k + 3] = a;
  }
  return rgba;
}

// Coastal tile: west half (x < 128) is ocean (-20 m), east half (x >= 128) is land (+40 m).
function makeWestSeaEastLandTile(splitX = 128) {
  const rgba = new Uint8ClampedArray(256 * 256 * 4);
  const sea = encodeTerrariumPixel(-20);
  const land = encodeTerrariumPixel(40);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const k = (y * 256 + x) * 4;
      const px = x < splitX ? sea : land;
      rgba[k] = px[0]; rgba[k + 1] = px[1]; rgba[k + 2] = px[2]; rgba[k + 3] = px[3];
    }
  }
  return rgba;
}

test('isFreeWarpAllowed is open in free-explore mode and locks cleanly on gameLock/strictCareer', () => {
  assert.equal(isFreeWarpAllowed(), true);
  assert.equal(isFreeWarpAllowed({ search: '?landfall=coast&region=lisbon' }), true);
  assert.equal(isFreeWarpAllowed({ gameLocked: true }), false);
  assert.equal(isFreeWarpAllowed({ search: '?gameLock=1' }), false);
  assert.equal(isFreeWarpAllowed({ search: new URLSearchParams('strictCareer=1') }), false);
});

test('parseLatLon parses decimal, cardinal, swapped hemisphere, DDM, and DMS coordinates', () => {
  const dec = parseLatLon('43.836, -69.514');
  assert.ok(dec && !dec.error);
  assert.ok(Math.abs(dec.latitude - 43.836) < 1e-4);
  assert.ok(Math.abs(dec.longitude - -69.514) < 1e-4);

  const space = parseLatLon('38.7075 -9.1365');
  assert.ok(space && !space.error);
  assert.ok(Math.abs(space.latitude - 38.7075) < 1e-4);
  assert.ok(Math.abs(space.longitude - -9.1365) < 1e-4);

  const labeled = parseLatLon('lat=33.86 lon=151.22');
  assert.ok(labeled && !labeled.error);
  assert.ok(Math.abs(labeled.latitude - 33.86) < 1e-4);
  assert.ok(Math.abs(labeled.longitude - 151.22) < 1e-4);

  const cardinal = parseLatLon('43.836° N, 69.514° W');
  assert.ok(cardinal && !cardinal.error);
  assert.ok(Math.abs(cardinal.latitude - 43.836) < 1e-4);
  assert.ok(Math.abs(cardinal.longitude - -69.514) < 1e-4);

  const prefixHemi = parseLatLon('S 33.86 E 151.22');
  assert.ok(prefixHemi && !prefixHemi.error);
  assert.ok(Math.abs(prefixHemi.latitude - -33.86) < 1e-4);
  assert.ok(Math.abs(prefixHemi.longitude - 151.22) < 1e-4);

  const swapped = parseLatLon('69.514W, 43.836N');
  assert.ok(swapped && !swapped.error);
  assert.ok(Math.abs(swapped.latitude - 43.836) < 1e-4);
  assert.ok(Math.abs(swapped.longitude - -69.514) < 1e-4);

  const ddm = parseLatLon("43° 50.16' N, 69° 30.84' W");
  assert.ok(ddm && !ddm.error);
  assert.ok(Math.abs(ddm.latitude - 43.836) < 1e-3);
  assert.ok(Math.abs(ddm.longitude - -69.514) < 1e-3);

  const dms = parseLatLon(`38°42'27"N 9°08'11"W`);
  assert.ok(dms && !dms.error);
  assert.ok(Math.abs(dms.latitude - (38 + 42 / 60 + 27 / 3600)) < 1e-4);
  assert.ok(Math.abs(dms.longitude - -(9 + 8 / 60 + 11 / 3600)) < 1e-4);

  const dmsLetters = parseLatLon('38d 42m 27s N, 9d 8m 11s W');
  assert.ok(dmsLetters && !dmsLetters.error);
  assert.ok(Math.abs(dmsLetters.latitude - dms.latitude) < 1e-4);
  assert.ok(Math.abs(dmsLetters.longitude - dms.longitude) < 1e-4);

  assert.equal(formatWarpLatLon(43.836, -69.514, 2), '43.84° N, 69.51° W');
});

test('parseLatLon rejects out-of-range coordinates with error and returns null for place names', () => {
  const badLat = parseLatLon('92.5, -10.0');
  assert.ok(badLat?.error);
  const badLon = parseLatLon('20.0, 210.0');
  assert.ok(badLon?.error);
  const badPair = parseLatLon('40N 50S');
  assert.ok(badPair?.error);

  assert.equal(parseLatLon('Venice'), null);
  assert.equal(parseLatLon('Pemaquid Point, Maine'), null);
  assert.equal(parseLatLon('San Francisco Bay'), null);
  assert.equal(parseLatLon(''), null);
});

test('buildWarpGazetteer and searchLocalPlaces resolve presets, accents, aliases, tide stations, and oceans', () => {
  const gaz = buildWarpGazetteer();
  assert.ok(gaz.length >= 120, `expected rich global gazetteer, got ${gaz.length}`);

  const lisbon = searchLocalPlaces('Lisbon')[0];
  assert.equal(lisbon?.regionId, 'lisbon');

  const lisboa = searchLocalPlaces('Lisboa')[0];
  assert.equal(lisboa?.regionId, 'lisbon');

  const cadiz = searchLocalPlaces('Cadiz')[0];
  assert.equal(cadiz?.regionId, 'cadiz');

  const nyc = searchLocalPlaces('New York')[0];
  assert.equal(nyc?.regionId, 'new-amsterdam');

  const saba = searchLocalPlaces('Saba')[0];
  assert.equal(saba?.regionId, 'saba');

  const pemaquid = searchLocalPlaces('Pemaquid Point')[0];
  assert.ok(pemaquid && Math.abs(pemaquid.latitude - 43.836) < 0.1);

  const venice = searchLocalPlaces('Venice')[0];
  assert.ok(venice && Math.abs(venice.latitude - 45.43) < 0.1 && Math.abs(venice.longitude - 12.34) < 0.1);

  const nemo = searchLocalPlaces('Point Nemo')[0];
  assert.equal(nemo?.kind, 'ocean');
});

test('geocodePlaceOnline routes landmark/comma queries to Nominatim and city queries to Open-Meteo with fallback', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.includes('nominatim.openstreetmap.org')) {
      return {
        ok: true,
        json: async () => [{
          name: 'Pemaquid Point',
          display_name: 'Pemaquid Point, Bristol, Lincoln County, Maine, United States',
          lat: '43.8406',
          lon: '-69.5097',
          category: 'place',
          type: 'neighbourhood',
        }],
      };
    }
    if (url.includes('geocoding-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          results: [{
            name: 'Palermo',
            admin1: 'Sicily',
            country: 'Italy',
            latitude: 38.1157,
            longitude: 13.3615,
            feature_code: 'PPLA',
          }],
        }),
      };
    }
    return { ok: false };
  };

  const landmark = await geocodePlaceOnline('Pemaquid Point, Maine', { fetchImpl: mockFetch });
  assert.equal(landmark[0]?.source, 'nominatim');
  assert.ok(calls[0].includes('nominatim.openstreetmap.org'));

  calls.length = 0;
  const city = await geocodePlaceOnline('Palermo', { fetchImpl: mockFetch });
  assert.equal(city[0]?.source, 'open-meteo');
  assert.equal(city[0]?.name, 'Palermo');
  assert.ok(calls[0].includes('geocoding-api.open-meteo.com'));
});

test('probeRealDemWater and resolveWaterWarpTarget guarantee on-water routing for open ocean, coasts, and deep inland', async () => {
  // 1. Open ocean coordinate (mid-Atlantic 30, -40) with ocean Terrarium tiles -> mode: 'ocean', zero fake island
  const oceanTile = makeConstantTerrariumTile(-4200);
  const oceanFetch = async () => oceanTile;
  const oceanProbe = await probeRealDemWater(30, -40, { fetchImpl: oceanFetch });
  assert.equal(oceanProbe?.kind, 'ocean');
  const oceanTarget = await resolveWaterWarpTarget(
    { name: '30.000° N, 40.000° W', latitude: 30, longitude: -40, kind: 'coord' },
    { fetchImpl: oceanFetch, rings: REAL_WORLD_RINGS }
  );
  assert.equal(oceanTarget.mode, 'ocean');
  const oceanUrl = buildWarpURL('https://www.sixcailloux.com/waterworld/?landfall=dock&region=lisbon&sailFore=0&sailMain=0&sailMizzen=0&canvas=furl', oceanTarget);
  assert.equal(oceanUrl.searchParams.get('ocean'), '1');
  assert.equal(oceanUrl.searchParams.get('landfall'), null);
  assert.equal(oceanUrl.searchParams.get('region'), null);
  assert.equal(oceanUrl.searchParams.get('sailFore'), null);
  assert.equal(oceanUrl.searchParams.get('canvas'), null);
  assert.equal(oceanUrl.searchParams.get('lat'), '30');
  assert.equal(oceanUrl.searchParams.get('lon'), '-40');

  // 2. Coastal tile (west sea, east land) -> mode: 'coast' with shoreBearing ~90° (land to East)
  const westSea = makeConstantTerrariumTile(-20);
  const eastLand = makeConstantTerrariumTile(45);
  const coastalFetch = async (url) => {
    const m = url.match(/\/terrarium\/\d+\/(\d+)\/(\d+)\.png$/);
    if (!m) return { ok: false };
    const tx = Number(m[1]);
    // At lat=43.836, lon=-69.514, zoom=10 -> fx ≈ 314.27 -> tx0 = 313, tx1 = 314
    return tx <= 313 ? westSea : makeWestSeaEastLandTile(128);
  };
  const coastProbe = await probeRealDemWater(43.836, -69.514, { fetchImpl: coastalFetch });
  assert.equal(coastProbe?.kind, 'coast');
  assert.ok(coastProbe.shoreBearing >= 60 && coastProbe.shoreBearing <= 120, `expected east shoreBearing, got ${coastProbe.shoreBearing}`);

  // 3. Deep inland coordinate (Denver 39.74, -104.99) -> snaps globally to nearest real ocean coast!
  assert.equal(pointInLandRings(39.74, -104.99, REAL_WORLD_RINGS), true);
  assert.equal(pointInLandRings(30.0, -40.0, REAL_WORLD_RINGS), false);
  const inlandTile = makeConstantTerrariumTile(1609);
  const denverFetch = async (url) => {
    if (url.includes('terrarium')) return inlandTile;
    return { ok: false };
  };
  const denverTarget = await resolveWaterWarpTarget(
    { name: 'Denver', latitude: 39.74, longitude: -104.99, kind: 'coast' },
    { fetchImpl: denverFetch, rings: REAL_WORLD_RINGS }
  );
  assert.equal(denverTarget.mode, 'coast');
  assert.equal(denverTarget.snappedFromInland, true);
  assert.ok(denverTarget.movedKm > 900, `Denver should move >900 km to ocean coast (moved ${denverTarget.movedKm} km)`);
  const coastUrl = buildWarpURL('https://www.sixcailloux.com/waterworld/', denverTarget, { protectSavedCareer: true });
  assert.equal(coastUrl.searchParams.get('landfall'), 'coast');
  assert.equal(coastUrl.searchParams.get('regionName'), 'Denver');
  assert.equal(coastUrl.searchParams.get('newVoyage'), '1');

  // 4. Below-sea-level inland depression (Death Valley 36.24, -116.82) must NOT be misclassified as open ocean
  const dvTile = makeConstantTerrariumTile(-85);
  const dvFetch = async (url) => (url.includes('terrarium') ? dvTile : { ok: false });
  const dvTarget = await resolveWaterWarpTarget(
    { name: 'Death Valley', latitude: 36.24, longitude: -116.82, kind: 'coast' },
    { fetchImpl: dvFetch, rings: REAL_WORLD_RINGS }
  );
  assert.equal(dvTarget.mode, 'coast');
  assert.equal(dvTarget.snappedFromInland, true);
  assert.ok(dvTarget.longitude < -117.5, `Death Valley should snap west to Pacific coast (got lon ${dvTarget.longitude})`);
});

test('global snapCoordinateToCoastlineRings snaps inland Asia without flipping to the Americas', () => {
  // Chengdu, China (30.67, 104.06) should snap to East/South China Sea (lon > 100), never Americas!
  const snap = snapCoordinateToCoastlineRings(30.67, 104.06, REAL_WORLD_RINGS, Infinity);
  assert.ok(snap);
  assert.ok(snap.longitude > 90 && snap.longitude < 130, `expected Asian coast lon, got ${snap.longitude}`);
});

test('resolveWarpQuery handles direct presets, coordinates, and online places cleanly', async () => {
  const lisbonRes = await resolveWarpQuery('Lisbon');
  assert.equal(lisbonRes.mode, 'preset');
  assert.equal(lisbonRes.regionId, 'lisbon');

  const lisbonUrl = buildWarpURL('https://www.sixcailloux.com/waterworld/?ocean=1&lat=30&lon=-40', lisbonRes);
  assert.equal(lisbonUrl.searchParams.get('ocean'), null);
  assert.equal(lisbonUrl.searchParams.get('region'), 'lisbon');
  assert.equal(lisbonUrl.searchParams.get('landfall'), 'coast');

  const sabaRes = await resolveWarpQuery('Saba');
  const sabaUrl = buildWarpURL('https://www.sixcailloux.com/waterworld/?region=lisbon&lat=38.7&lon=-9.1&regionName=Foo', sabaRes);
  assert.equal(sabaUrl.searchParams.get('region'), null);
  assert.equal(sabaUrl.searchParams.get('regionName'), null);
  assert.equal(sabaUrl.searchParams.get('landfall'), 'coast');

  const oceanCoordRes = await resolveWarpQuery('30.0, -40.0', {
    fetchImpl: async () => makeConstantTerrariumTile(-4000),
    rings: REAL_WORLD_RINGS,
  });
  assert.equal(oceanCoordRes.mode, 'ocean');
  assert.equal(oceanCoordRes.latitude, 30);
  assert.equal(oceanCoordRes.longitude, -40);
});
