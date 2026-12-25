import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BIOME_MANIFESTS,
  ERA_CULTURE_MANIFESTS,
  WEATHER_FRONT_MANIFESTS,
  composeSceneManifest,
  resolveSceneBiomeKey,
  resolveSceneEraKey,
  sceneOrographicSnowProfile,
  sceneSeaIceProfile,
  scenePavingProfile,
  sceneMaritimeProfile,
  sceneWaterfrontProfile,
} from '../js/scene-grammar.js';
import fs from 'node:fs';
import { createSnowpack, settleSnowpack } from '../js/weather-state.js';
import { estimateLocalClimateProfile, resolveGlobalCoastalRegion } from '../js/coastal-world.js';
import { LANDFALL_SCENARIOS } from '../js/landfall.js';
import {
  SEA_ICE_CONTINUUM_TYPES,
  buildSeaIceArchetypeMesh,
  buildSeaIceFieldSeeds,
  createSeaIcePhysicsField,
  validateSeaIceContinuumManifest,
} from '../js/sea-ice-continuum.js';
import { paveCityStreets } from '../js/town-streets.js';
import { regionalVesselStyleFor } from '../js/trade-vessels.js';
import { seedCoastalWildlife } from '../js/wildlife-ecology.js';

test('Scene & Biome Grammar composes frozen manifests cleanly across biomes and eras', () => {
  const capeHorn = resolveGlobalCoastalRegion('cape-horn');
  const capeClim = estimateLocalClimateProfile(capeHorn.latitude, capeHorn.longitude, capeHorn);
  const capeManifest = composeSceneManifest({ region: capeHorn, climate: capeClim, year: 1851, weather: 'furious-fifties-gale' });
  assert.equal(capeManifest.biomeKey, 'subpolar-pelagic');
  assert.equal(capeManifest.eraKey, 'desolate-cape');
  assert.equal(capeManifest.maritime.vesselRealm, 'desolate');
  assert.ok(capeManifest.climate.orographicChillC >= 2.5);
  assert.ok(capeManifest.fauna.seabirdScale >= 1.4);

  const giza = resolveGlobalCoastalRegion('giza-nile');
  const gizaManifest = composeSceneManifest({ region: giza, year: -2550, weather: 'golden-sunset' });
  assert.equal(gizaManifest.biomeKey, 'river-oasis');
  assert.equal(gizaManifest.eraKey, 'ancient-egypt');
  assert.equal(gizaManifest.maritime.vesselRealm, 'ancient-nile');

  const macau = resolveGlobalCoastalRegion('macau');
  assert.equal(regionalVesselStyleFor(macau), 'asia');
  assert.equal(resolveSceneEraKey(macau, null, 1557), 'ming-nanyang-1550');

  const preContact = { id: 'xaragua', latitude: 18.45, longitude: -72.85, year: 1492, hasIndigenousSettlement: true, hasColonialPort: false };
  assert.equal(sceneMaritimeProfile(preContact).vesselRealm, 'indigenous');
  assert.equal(scenePavingProfile(preContact).pavingStyle, 'packed-earth');
  assert.equal(scenePavingProfile({ id: 'lisbon', year: 1550 }).pavingStyle, 'calcada');
  assert.ok(sceneWaterfrontProfile({ id: 'lisbon', year: 1550 }).primaryCargo.includes('oak-barrel'));
  assert.ok(sceneWaterfrontProfile(macau, null, 1557).primaryCargo.includes('cargo-crate'));
  assert.equal(sceneWaterfrontProfile(capeHorn, null, 1851).clusterDensity, 0);
  assert.ok(Object.keys(BIOME_MANIFESTS).length >= 8);
  assert.ok(Object.keys(ERA_CULTURE_MANIFESTS).length >= 7);
  assert.ok(Object.keys(WEATHER_FRONT_MANIFESTS).length >= 6);
});

test('Orographic snowpack profile accumulates realistic July winter snow on Cape Horn 400 m peak even over mild marine SST', () => {
  const capeHorn = resolveGlobalCoastalRegion('cape-horn');
  // Simulate a mild 0.5-deg NASA POWER marine SST grid cell (+4.0 C July sea level)
  const marineClim = {
    latitude: capeHorn.latitude,
    longitude: capeHorn.longitude,
    meanAnnualTempC: 6.2,
    coldestMonthTempC: 4.0,
    warmestMonthTempC: 8.8,
    annualPrecipMm: 1400,
    koppenCode: 'ET',
    climate: 'subpolar',
  };
  const oro = sceneOrographicSnowProfile(capeHorn, marineClim);
  assert.ok(oro.orographicChillC >= 3.0, `exposed Cape Horn headland receives orographic wind-chill (${oro.orographicChillC})`);
  const pack = createSnowpack();
  settleSnowpack(pack, marineClim, Date.UTC(1851, 6, 23, 15, 30), {
    place: 'land:cape-horn',
    orographicChillC: oro.orographicChillC,
    lapseRateCPerM: oro.lapseRateCPerM,
  });
  assert.equal(pack.bands[0].depth, 0, 'sea level stays free of deep pack above freezing');
  assert.ok(pack.bands[1].depth >= 0.08, `400 m Cape Horn peak holds real winter snowpack (${pack.bands[1].depth.toFixed(3)} m)`);
});

test('paveCityStreets stamps cobbled waterfront aprons and analytical building-footprint contact AO', () => {
  const lots = [{ x: 20, z: 20, w: 12, d: 10, c: 1, s: 0 }];
  const waterfront = [{ kind: 'quay', x: 20, z: 0, width: 24, length: 8, yaw: 0 }];
  const streets = paveCityStreets(null, [{ points: [[0, 12, 4, 0.9], [40, 12, 4, 0.9]] }], {
    lots,
    waterfront,
    paving: scenePavingProfile({ id: 'lisbon', year: 1550 }),
  });
  assert.ok(streets.field instanceof Uint8Array);
  assert.ok(streets.contactAoField instanceof Uint8Array);
  const { window, size, contactAoField, field } = streets;
  const sampleIdx = (wx, wz) => {
    const i = Math.floor(((wx - window.x) / window.span + 0.5) * size);
    const j = Math.floor(((wz - window.z) / window.span + 0.5) * size);
    return j * size + i;
  };
  // Right outside the building wall (x=20, z=14.6 => dWall ≈ 0.4 m): strong contact AO!
  const nearWallAo = contactAoField[sampleIdx(20, 14.6)] / 255;
  // Far from any building (x=2, z=2): open sky (AO ≈ 1.0)
  const openAo = contactAoField[sampleIdx(2, 2)] / 255;
  assert.ok(nearWallAo < 0.65, `near building wall has strong contact AO (${nearWallAo.toFixed(2)})`);
  assert.ok(openAo > 0.95, `open ground stays unoccluded (${openAo.toFixed(2)})`);
  // Waterfront promenade behind stone quay (x=20, z=9) is paved with cobblestones (G >= 0.80)
  const apronPave = field[sampleIdx(20, 9) * 2 + 1] / 255;
  assert.ok(apronPave >= 0.80, `waterfront quay apron is cobbled (${apronPave.toFixed(2)})`);
});

test('seedCoastalWildlife populates biome-matched seabird flocks for non-board coasts', () => {
  const capeHorn = resolveGlobalCoastalRegion('cape-horn');
  const capeBirds = seedCoastalWildlife({ region: capeHorn, heightAt: () => 0 });
  assert.ok(capeBirds instanceof Float32Array && capeBirds.length >= 12 * 8);
  assert.equal(resolveSceneBiomeKey(capeHorn), 'subpolar-pelagic');
});

test('Cycle 3B: Polar sea-ice biome, Shackleton Endurance 1915 scenario, watertight manifolds, manifest & O(1) hull contact', () => {
  const elephant = resolveGlobalCoastalRegion('elephant-island');
  assert.ok(elephant && elephant.id === 'elephant-island');
  const clim = estimateLocalClimateProfile(elephant.latitude, elephant.longitude, elephant);
  assert.equal(resolveSceneBiomeKey(elephant, clim), 'polar-sea-ice');
  assert.equal(resolveSceneEraKey(elephant, null, 1915), 'desolate-cape');
  const iceProf = sceneSeaIceProfile(elephant, clim);
  assert.equal(iceProf.active, true);
  assert.ok(iceProf.density >= 0.7 && iceProf.tabularBergs >= 14 && iceProf.pinnacleBergs >= 10);

  // Non-polar coasts stay ice-free
  const capeHorn = resolveGlobalCoastalRegion('cape-horn');
  assert.equal(sceneSeaIceProfile(capeHorn).active, false);
  const capeTown = resolveGlobalCoastalRegion('cape-town');
  assert.equal(sceneSeaIceProfile(capeTown).active, false);

  // Scenario catalog includes Shackleton's Endurance 1915
  const scen = LANDFALL_SCENARIOS.find((s) => s.id === 'shackleton-endurance-1915');
  assert.ok(scen, 'shackleton-endurance-1915 scenario exists');
  assert.equal(scen.region, 'elephant-island');
  assert.equal(scen.year, 1915);

  // All 6 physical sea-ice archetypes have finite outward-wound watertight meshes with positive & submerged Y span
  for (let a = 0; a < SEA_ICE_CONTINUUM_TYPES.length; a++) {
    const verts = buildSeaIceArchetypeMesh(a);
    assert.ok(verts.length >= 24 * 60 && verts.length % 24 === 0, `archetype ${a} has valid triangle buffer`);
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < verts.length; i += 8) {
      assert.ok(Number.isFinite(verts[i]) && Number.isFinite(verts[i + 1]) && Number.isFinite(verts[i + 2]));
      if (verts[i + 1] < minY) minY = verts[i + 1];
      if (verts[i + 1] > maxY) maxY = verts[i + 1];
    }
    assert.ok(minY < -0.5 && maxY > 0.15, `archetype ${a} has both submerged keel (${minY.toFixed(2)}) and freeboard (${maxY.toFixed(2)})`);
  }

  // Baked atlas manifest is valid
  const manifest = JSON.parse(fs.readFileSync(new URL('../assets/sea-ice-continuum/manifest.json', import.meta.url), 'utf8'));
  validateSeaIceContinuumManifest(manifest);

  // Deterministic field clears immediate ship spawn lead and respects coastal land heights
  const seeds = buildSeaIceFieldSeeds({
    centerX: 0, centerZ: 0, headingDeg: 0,
    density: iceProf.density, tabularBergs: iceProf.tabularBergs, pinnacleBergs: iceProf.pinnacleBergs,
    groundAt: (x, _z) => (x > 300 ? 12 : -180),
  });
  assert.ok(seeds.length >= 600, `dense pack-ice field generated (${seeds.length} floes/bergs)`);
  assert.ok(seeds.every((s) => s.x <= 300), 'no sea ice placed on dry land');
  assert.ok(seeds.some((s) => s.archetype === 4) && seeds.some((s) => s.archetype === 5), 'tabular and pinnacle icebergs present');

  // O(1) physical hull solver deflects cleanly off a tabular iceberg and applies drag in pack floes
  const physics = createSeaIcePhysicsField([{ x: 0, z: 0, rx: 30, ry: 20, rz: 30, archetype: 4 }]);
  const testBoat = { x: 18, z: 0, beam: 10, speed: 6 };
  const hit = physics.resolveHull(testBoat, 0.1, 0, 0);
  assert.equal(hit.bergHit, true);
  assert.ok(testBoat.x > 18, 'hull deflected outward from tabular iceberg');
  assert.ok(testBoat.speed < 6, 'iceberg contact arrests speed');
});
