// Copyright (c) 2026 Six Cailloux, LLC. MIT.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import {
  LANDFALL_SCENARIOS,
  SCENARIO_CATEGORIES,
  scenarioStageURL,
} from '../js/landfall.js';
import { SHIP_COLORS } from '../js/ship-colors.js';
import {
  SPANISH_MAIN_1550_REGIONS,
  COLONIAL_ERAS,
  resolveColonialEra,
  HISTORICAL_1550_PORTS,
  findHistoricalColonialPort,
  hasHistorical1550ColonialPort,
  computeColonyGrowthProfile,
  INDIGENOUS_CULTURE_REGIONS,
  UNINHABITED_PELAGIC_ISLANDS,
  resolveIndigenousCultureRegion,
  computeIndigenousSettlementProfile,
  SOVEREIGN_INDIGENOUS_POLITIES,
  createIndigenousSovereigntyState,
  getActiveIndigenousSovereigntyState,
  setActiveIndigenousSovereigntyState,
  resetActiveIndigenousSovereigntyState,
  serializeIndigenousSovereignty,
  restoreIndigenousSovereignty,
  resolveRegionSovereigntyRecord,
  applyIndigenousSupportAction,
  COCONUT_PALM_GENOME_SPEC,
  coastalUberNoise2D,
  resolveGlobalCoastalRegion,
  resolveGeographicCoastalProvince,
  synthesizeCoastalTerrain,
  synthesizeCoastalBeaches,
  synthesizeCoastalBiome,
  synthesizeCoastalAlbedo,
  placeCoastalPort,
  portClearanceEnvelope,
  buildCityTypeGeometry,
  settlePortOnWaterfront,
  seedCoastalVegetation,
  buildCoastalMesh,
  generateProceduralCoastalPack,
  upgradeProceduralPackWithRealDEM,
  despikeCoastalDem,
  canonicalCoastalCellId,
  build1550HistoricalTerritoryPack,
  encode1550TerritoryCachePayload,
  apply1550TerritoryCachePayload,
  runLandfallDiscoveryPipeline,
  smoothCoastlineAndForeshoreBeaches,
  detectCoastalContinuationDirs,
  stitchCoastalSectionBorders,
  generateCoastalNeighborSection,
  classifyKoppenClimateFromNormals,
  estimateLocalClimateProfile,
  fetchPublicClimateProfile,
  createCoastalViews,
  settleDockBerth,
  drownDemCoastalRinging,
} from '../js/coastal-world.js';
import { OLD_WORLD_NO_TREES, oldWorldCountry, registerBakedBoard } from '../js/old-world.js';
import { BAKED_BOARDS } from '../js/board-model.js';
import { CITY_GROUND, CITY_TREES, cityFootprintsOverlap, footprint, segRectDist } from '../js/old-world-city.js';
import { widenBoardRivers } from '../js/old-world-board.js';
import { CITY_BUILDING_TYPES, CITY_QUAY, CITY_TYPE, CITY_TYPED_FLOATS, cityFamilyOf, cityGunType } from '../js/old-world-buildings.js';
import zlib from 'node:zlib';
import { findNearestPier, MOORING_LINE_REACH_M } from '../js/boarding-docking.js';
import {
  FOREST_SPECIES,
  FOREST_ROOT_FLOATS,
  SUBTROPICAL_FOREST_ASSETS,
  PORTUGAL_FOREST_ASSETS,
  loadForestScenery,
  forestPackRoots,
} from '../js/forest-scenery.js';
import {
  terrainSample,
  safeLandfallStart,
  constrainIslandMotion,
} from '../js/terrain-model.js';
import { coastalRegionStageURL, coastalSeaForRegion } from '../js/landfall.js';
import { vegetationProbability } from '../js/vegetation.js';

// One city type's building as its builder draws it, as js/old-world-buildings.js compileCityBuildingType asks for it.
const buildType = (type) => {
  const spec = CITY_BUILDING_TYPES[type];
  return buildCityTypeGeometry({ id: type, kind: spec.builder ?? null, width: spec.width, length: spec.length, height: spec.height, foundationDepth: spec.foundationDepth, materialKind: spec.materialKind, roofPitch: spec.roofPitch, cairnSpec: spec.builder ? null : spec });
};
// Every vertex finite, every normal of unit length.
const assertSoundMesh = (geom, what) => {
  for (let i = 0; i < geom.vertices.length; i += 8) {
    assert.ok(geom.vertices.subarray(i, i + 8).every(Number.isFinite), `${what}: finite vertex`);
    const nLen = Math.hypot(geom.vertices[i + 3], geom.vertices[i + 4], geom.vertices[i + 5]);
    assert.ok(Math.abs(nLen - 1) < 1e-4, `${what}: unit normal`);
  }
};

// A board's survey, bilinearly brought up to an n x n grid.
function upsampleSurvey(survey, n) {
  const sN = Math.round(Math.sqrt(survey.length)), out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const sy = (j / (n - 1)) * (sN - 1), y0 = Math.min(sN - 2, Math.floor(sy)), ty = sy - y0;
    for (let i = 0; i < n; i++) {
      const sx = (i / (n - 1)) * (sN - 1), x0 = Math.min(sN - 2, Math.floor(sx)), tx = sx - x0;
      const a = survey[y0 * sN + x0], b = survey[y0 * sN + x0 + 1], c = survey[(y0 + 1) * sN + x0], d = survey[(y0 + 1) * sN + x0 + 1];
      out[j * n + i] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  return out;
}
const readBoard = (key) => JSON.parse(fs.readFileSync(new URL(`../${BAKED_BOARDS[key]}`, import.meta.url), 'utf8'));
// A port laid on its board ('lisbon:1550'), on the ground the board was founded on. Only a registered board lays a
// town, works and waterfront, and a registration stands for the rest of the file, so tests that lay one come late.
function boardPack(key) {
  const baked = readBoard(key);
  const region = { ...baked.region, size: 257, biomeSize: 64, albedoSize: 64, vegetationCandidates: 100, year: baked.year };
  registerBakedBoard(baked);
  return generateProceduralCoastalPack(region, {}, upsampleSurvey(baked.survey, region.size));
}

test('Spanish Main ~1550 gazetteer resolves all curated ports with deterministic metadata', () => {
  const expectedIds = [
    'saba',
    'cartagena',
    'nombre-de-dios',
    'santo-domingo',
    'havana',
    'san-juan',
    'lisbon',
  ];
  assert.deepEqual(Object.keys(SPANISH_MAIN_1550_REGIONS), expectedIds);
  for (const id of expectedIds) {
    const r = resolveGlobalCoastalRegion(id);
    assert.equal(r.id, id);
    assert.equal(r.era, 1550);
    assert.ok(r.latitude > 8 && r.latitude < 42);
    assert.ok(r.longitude > -85 && r.longitude < -5);
    assert.ok(r.span >= 4096);
    assert.ok(r.size >= 65);
    assert.ok(Object.isFrozen(r));
  }
  assert.throws(() => resolveGlobalCoastalRegion('atlantis'), /Unknown Spanish Main/);
  assert.throws(() => resolveGlobalCoastalRegion({ latitude: 95, longitude: 0 }), /latitude/);
  assert.throws(() => resolveGlobalCoastalRegion({ latitude: 10, longitude: 195 }), /longitude/);
});

test('1550 Lisbon departure dock faces down the Tagus, in water the caravel floats in', () => {
  const pack = generateProceduralCoastalPack('lisbon', {
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    vegetationCandidates: 1500,
  });
  assert.equal(pack.region.id, 'lisbon');
  assert.equal(pack.region.portType, 'royal-arsenal-dock');
  assert.ok(pack.views.dock, 'Lisbon pack exposes a dedicated dock departure view');
  assert.equal(pack.views.dock.heading, 255, 'Lisbon dock berth faces 255° WSW down the Tagus channel past Ribeira das Naus and Torre de Belém');
  assert.ok(pack.views.dock.depth >= 5.5, `Lisbon dock berth has deep navigable water (${pack.views.dock.depth.toFixed(1)}m)`);
  assert.equal(pack.views.dock.moved, false, 'Lisbon dock berth clears the caravel draft without displacement');
});

test('global coastal resolver generates deterministic region descriptors for any coordinate worldwide', () => {
  const globalSites = [
    { name: 'Lisbon · Tagus Estuary', latitude: 38.707, longitude: -9.136, expectedClimate: 'mediterranean' },
    { name: 'Acapulco · Manila Galleon Port', latitude: 16.849, longitude: -99.908, expectedClimate: 'tropical' },
    { name: 'NagasakiBay', latitude: 32.75, longitude: 129.867, expectedClimate: 'subtropical' },
    { name: 'Bergen · Fjord Coast', latitude: 60.391, longitude: 5.322, expectedClimate: 'subpolar' },
  ];
  for (const site of globalSites) {
    const a = resolveGlobalCoastalRegion(site);
    const b = resolveGlobalCoastalRegion(site);
    assert.deepEqual(a, b, 'global coordinate resolution is strictly deterministic');
    assert.equal(a.climate, site.expectedClimate);
    assert.ok(a.shoreBearing >= 0 && a.shoreBearing < 360);
    assert.ok(a.peakElevationMetres >= 40 && a.peakElevationMetres <= 900);
  }

  // Verify coastline ring normal inference
  const rings = [[[-75.6, 10.4], [-75.5, 10.4], [-75.5, 10.5]]];
  const withRings = resolveGlobalCoastalRegion({
    latitude: 10.38,
    longitude: -75.55,
    coastlineRings: rings,
  });
  assert.ok(Number.isFinite(withRings.shoreBearing));
});

test('3D coastal terrain and bathymetry synthesize navigable channels, beaches, headlands and inland relief', () => {
  for (const id of ['cartagena', 'nombre-de-dios', 'saba']) {
    const region = resolveGlobalCoastalRegion({ ...SPANISH_MAIN_1550_REGIONS[id], size: 65, biomeSize: 64, albedoSize: 64 });
    const heights = synthesizeCoastalTerrain(region);
    assert.equal(heights.length, region.size ** 2);
    let minH = Infinity;
    let maxH = -Infinity;
    for (const h of heights) {
      assert.ok(Number.isFinite(h));
      minH = Math.min(minH, h);
      maxH = Math.max(maxH, h);
    }
    assert.ok(minH <= -25 && minH >= -120, `offshore seabed reaches navigable depth (${minH}m)`);
    assert.ok(maxH >= 60 && maxH <= 895, `inland relief rises to coastal hills/peaks (${maxH}m)`);

    const mesh = buildCoastalMesh(region, heights);
    assert.ok(mesh.indices.length > 0 && mesh.indices.length % 3 === 0);
    assert.ok(mesh.submergedIndices.length > 0 && mesh.submergedIndices.length % 3 === 0);
    for (let i = 0; i < mesh.vertices.length; i += 8) {
      const nLen = Math.hypot(mesh.vertices[i + 3], mesh.vertices[i + 4], mesh.vertices[i + 5]);
      assert.ok(Math.abs(nLen - 1) < 1e-4, 'unit surface normal');
    }
  }
});

test('coastal beaches and procedural RGBA albedo distinguish swash zones, dry sand berms, cliffs and forest', () => {
  const region = resolveGlobalCoastalRegion({ ...SPANISH_MAIN_1550_REGIONS.cartagena, size: 65, biomeSize: 64, albedoSize: 64 });
  const heights = synthesizeCoastalTerrain(region);
  const beaches = synthesizeCoastalBeaches(region, heights);
  assert.equal(beaches.swashMask.length, region.biomeSize ** 2);
  assert.equal(beaches.drySandMask.length, region.biomeSize ** 2);
  assert.ok(beaches.beachCellCount > 16, 'sheltered bay produces a sandy foreshore');
  assert.ok(beaches.cells.length > 0);
  for (const cell of beaches.cells) {
    assert.ok(cell.elevation >= 0.4 && cell.elevation <= 6.5);
    assert.ok(cell.slope < 0.2);
  }

  const port = placeCoastalPort(region, heights);
  const biome = synthesizeCoastalBiome(region, heights, beaches, port);
  const albedo = synthesizeCoastalAlbedo(region, heights, beaches, port, biome);
  assert.equal(albedo.length, region.albedoSize * region.albedoSize * 4);
  for (let i = 3; i < albedo.length; i += 4) {
    assert.equal(albedo[i], 255, 'opaque terrain albedo');
  }
});

test('a port\'s anchor builds nothing; a mole of its waterfront keeps a hull off, the berth stays clear, and a mole is a sound mesh of parts', () => {
  const region = resolveGlobalCoastalRegion({ ...SPANISH_MAIN_1550_REGIONS['santo-domingo'], size: 65, biomeSize: 64, albedoSize: 64 });
  const heights = synthesizeCoastalTerrain(region);
  const port = placeCoastalPort(region, heights);

  assert.equal(port.regionId, 'santo-domingo');
  assert.equal(port.era, 1550);
  assert.ok(port.berth.depth >= 4.5, 'mooring berth clears deep-draft vessels');
  // Its town, works and waterfront are its board's (js/old-world-board.js, js/board-waterfront.js).
  assert.deepEqual(port.instances, []);
  assert.deepEqual(port.waterfront, []);
  assert.equal(port.reach, 0);
  assert.equal(portClearanceEnvelope(port, port.berth.x, port.berth.z, 4), true, 'nothing laid, nothing in the way');

  // A mole along the shore from the berth: its middle keeps a hull off, the open berth does not, and the port reaches it.
  const T = CITY_BUILDING_TYPES[CITY_TYPE.PIER];
  const mole = { kind: 'pier', type: CITY_TYPE.PIER, x: port.berth.x + 140, y: 0, z: port.berth.z, yaw: 0.4, width: T.width, length: T.length, deck: 2.15, seat: true };
  settlePortOnWaterfront(port, heights, region, [mole]);
  assert.deepEqual(port.waterfront, [mole]);
  assert.equal(portClearanceEnvelope(port, mole.x, mole.z, 4), false);
  assert.equal(portClearanceEnvelope(port, port.berth.x, port.berth.z, 4), true);
  assert.ok(port.reach >= Math.hypot(mole.x - port.center.x, mole.z - port.center.z), `the port reaches its mole (${port.reach.toFixed(0)} m)`);

  // The mole's own mesh, as its type is drawn and struck: whole triangles, finite, and built of its parts.
  const geom = buildType(CITY_TYPE.PIER);
  assert.equal(geom.indices.length, geom.triangleCount * 3);
  assert.ok(geom.triangleCount >= 100);
  assert.ok(geom.partAssembly.parts.length >= 2, 'a mole decomposes into its structural parts');
  for (const part of geom.partAssembly.parts) assert.ok(part.totalTriangleCount > 0, `${part.id} has its triangles`);
  assertSoundMesh(geom, 'timber mole');
});

test('coastal vegetation seeds palms, scrub and upland forest while clearing beaches and port footprints', () => {
  const region = resolveGlobalCoastalRegion({
    ...SPANISH_MAIN_1550_REGIONS['nombre-de-dios'],
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 12000,
  });
  const heights = synthesizeCoastalTerrain(region);
  const beaches = synthesizeCoastalBeaches(region, heights);
  const port = placeCoastalPort(region, heights);
  const biome = synthesizeCoastalBiome(region, heights, beaches, port);
  const veg = seedCoastalVegetation(region, heights, biome, beaches, port);

  assert.ok(FOREST_SPECIES.includes('palm'), 'FOREST_SPECIES registers Forestmodeler palm genome');
  assert.equal(COCONUT_PALM_GENOME_SPEC.species, 'palm');
  assert.equal(COCONUT_PALM_GENOME_SPEC.architecturalModel, 'Corner');
  assert.deepEqual(veg.trees, seedCoastalVegetation(region, heights, biome, beaches, port).trees);
  assert.ok(veg.stats.totalTrees > 250, 'dense coastal and upland stand seeded');
  assert.ok(veg.stats.palmCount > 0, 'tropical foreshore seeds palm fringe');
  assert.equal(veg.palmRoots.length, veg.stats.palmCount * FOREST_ROOT_FLOATS);
  for (let i = 0; i < veg.palms.length; i += 8) {
    const r = veg.palms[i + 3];
    const ht = veg.palms[i + 4];
    assert.ok(r >= 2.75 && r <= 4.25, 'palm plume radius matches Cocos nucifera band');
    assert.ok(ht >= 18.0 && ht <= 26.0, 'palm mature height matches Cocos nucifera band');
  }
  assert.ok(veg.stats.uplandCount > 0, 'upland slopes seed forest stands');
  assert.equal(
    veg.stats.totalTrees,
    veg.stats.palmCount + veg.stats.scrubCount + veg.stats.uplandCount
  );

  for (let i = 0; i < veg.trees.length; i += 8) {
    const x = veg.trees[i];
    const y = veg.trees[i + 1];
    const z = veg.trees[i + 2];
    assert.ok(y >= 2.4 && y <= 855, 'rooted above intertidal swash');
    assert.ok(Math.abs(y - terrainSample(heights, x, z, region)) < 0.05);
    assert.equal(portClearanceEnvelope(port, x, z, 10), true, 'tree clears port buildings and piers');
    const u = (x - region.x) / region.span + 0.5;
    const v = (z - region.z) / region.span + 0.5;
    assert.ok(vegetationProbability(biome, region.biomeSize, u, v) > 0);
  }
});

test('generateProceduralCoastalPack produces complete landfall packs and safe vessel starts for Spanish Main and global ports', () => {
  for (const spec of [
    { ...SPANISH_MAIN_1550_REGIONS.havana, size: 65, biomeSize: 64, albedoSize: 64, vegetationCandidates: 6000 },
    { name: 'Cartagena Global Probe', latitude: 10.423, longitude: -75.548, size: 65, biomeSize: 64, albedoSize: 64, vegetationCandidates: 6000 },
  ]) {
    const pack = generateProceduralCoastalPack(spec);
    assert.ok(pack.heights instanceof Float32Array);
    assert.ok(pack.biome instanceof Uint8Array);
    assert.ok(pack.albedo instanceof Uint8Array);
    assert.ok(pack.vegetation.trees instanceof Float32Array);
    assert.ok(Array.isArray(pack.port.waterfront), 'the port carries its waterfront as its board laid it');

    const caravel = { length: 20, beam: 6, hydrodynamics: { draft: 2.1 } };
    for (const [stageName, view] of Object.entries(pack.views)) {
      const start = safeLandfallStart(pack.heights, view, caravel, pack.region);
      const boat = { ...caravel, ...start, surgeVelocity: 3, leewayVelocity: 0.1 };
      assert.equal(
        constrainIslandMotion(pack.heights, boat, start.x, start.z, null, pack.region),
        false,
        `${pack.region.id} ${stageName} start clears vessel hull envelope`
      );
    }
  }

  const url = coastalRegionStageURL('https://example.com/ocean.html', 'cartagena', 'coast', 'clear');
  assert.equal(url.searchParams.get('region'), 'cartagena');
  assert.equal(url.searchParams.get('landfall'), 'coast');
  assert.equal(url.searchParams.get('lat'), '10.423');
  assert.equal(url.searchParams.get('lon'), '-75.548');
});

test('architectural port materials, foreshore palm places, beach sand vertex weights, and Terrarium DEM upgrade', async () => {
  const pack = generateProceduralCoastalPack({
    ...SPANISH_MAIN_1550_REGIONS.cartagena,
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 6000,
  });

  // A port's buildings are city types, drawn in the architectural materials (10=timber, 11=masonry, 12=stucco,
  // 13=terracotta, 14=recess). The forest draws palms, so the port only records where they stand.
  assert.ok(pack.port.palms instanceof Float32Array && pack.port.palms.length >= 8, 'port records foreshore palm places');
  const kinds = new Set();
  for (const type of [CITY_TYPE.QUAY, CITY_TYPE.PIER, CITY_TYPE.CUSTOMHOUSE, CITY_TYPE.WAREHOUSE, CITY_TYPE.HOUSE_EAVES]) {
    const { vertices } = buildType(type);
    for (let i = 0; i < vertices.length; i += 8) kinds.add(Math.round(vertices[i + 6]));
  }
  for (const k of [10, 11, 12, 13, 14]) {
    assert.ok(kinds.has(k), `the port's types include material kind ${k}`);
  }

  // Verify Uber-Noise is bounded, deterministic, and derivative-damped
  const u0 = coastalUberNoise2D(1.4, -0.8, 58109);
  const u1 = coastalUberNoise2D(1.4, -0.8, 58109);
  assert.equal(u0, u1);
  assert.ok(u0 >= 0 && u0 <= 1);

  // Adaptive near-shore subdivision refines shoreline cells
  assert.ok(pack.mesh.vertices.length > pack.region.size * pack.region.size * 8, 'adaptive 3x3 near-shore subdivision adds shoreline sub-vertices');

  // Verify coastal mesh encodes signed beach sand (+[0.02..1]) / rocky headland (-[0.02..1]) weight in vertex.kind.y
  let sandyVertices = 0;
  for (let i = 0; i < pack.mesh.vertices.length; i += 8) {
    const sandW = pack.mesh.vertices[i + 7];
    assert.ok(Math.abs(sandW) >= 0.015 && Math.abs(sandW) <= 1, 'procedural coast tag & sand/rock weight magnitude bounded in [0.02, 1]');
    if (sandW > 0.25) sandyVertices++;
  }
  assert.ok(sandyVertices > 10, 'coastal mesh marks foreshore vertices with smooth sand weights');

  // Verify upgradeProceduralPackWithRealDEM upgrades pack from synthetic Terrarium DEM + satellite imagery tiles
  const fakeTile = new Uint8ClampedArray(256 * 256 * 4);
  const fakeSatTile = new Uint8ClampedArray(256 * 256 * 4);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      // Periodic coastal bands across the tile so any sub-window has ~50% land (+4m..+90m) and ~50% sea (0m)
      const band = (x + y) % 64;
      const h = band >= 28 ? 3 + (band - 28) * 1.8 : 0;
      const val = Math.round((h + 32768) * 256);
      const idx = (y * 256 + x) * 4;
      fakeTile[idx] = (val >> 16) & 255;
      fakeTile[idx + 1] = (val >> 8) & 255;
      fakeTile[idx + 2] = val & 255;
      fakeTile[idx + 3] = 255;
      // Satellite tile: warm sand near shoreline (band 28..31), modern concrete on band 32..38, lush forest on band 39+
      if (band < 28) {
        fakeSatTile[idx] = 18;
        fakeSatTile[idx + 1] = 56;
        fakeSatTile[idx + 2] = 78;
      } else if (band < 32) {
        fakeSatTile[idx] = 224;
        fakeSatTile[idx + 1] = 198;
        fakeSatTile[idx + 2] = 152;
      } else if (band < 39) {
        // Modern neutral concrete/roof pixel to verify 1550s historical reforestation
        fakeSatTile[idx] = 168;
        fakeSatTile[idx + 1] = 166;
        fakeSatTile[idx + 2] = 164;
      } else {
        fakeSatTile[idx] = 44;
        fakeSatTile[idx + 1] = 96;
        fakeSatTile[idx + 2] = 48;
      }
      fakeSatTile[idx + 3] = 255;
    }
  }
  const upgraded = await upgradeProceduralPackWithRealDEM(pack, {
    fetchTile: async () => fakeTile,
    fetchSatelliteTile: async () => fakeSatTile,
  });
  assert.equal(upgraded.demSource.provider, 'aws-terrarium-srtm-etopo1');
  assert.equal(upgraded.demSource.satelliteOverlay, true);
  assert.equal(upgraded.demSource.zoom, 13);
  assert.equal(upgraded.demSource.nearshoreZoom, 14);
  assert.ok(Array.isArray(upgraded.port.waterfront));
  assert.ok(upgraded.vegetation.stats.totalTrees > 50, 'satellite + DEM upgrade seeds coastal palms and forest');

  // Verify canonical cell snapping, 1550 territory reconstruction, binary cache encoding, and First Explorer discovery workflow
  const cellA = canonicalCoastalCellId({ latitude: 18.468, longitude: -66.118 });
  const cellB = canonicalCoastalCellId({ latitude: 18.469, longitude: -66.119 });
  assert.equal(cellA.cellId, 'cell_18.48_-66.12');
  assert.equal(cellA.cellId, cellB.cellId);

  const pack1550 = build1550HistoricalTerritoryPack(upgraded);
  assert.ok(pack1550.territory1550.restoredEstuaryPct > 0);
  const encoded = encode1550TerritoryCachePayload(pack1550);
  assert.ok(encoded.byteLength > 16);
  const decodedPack = apply1550TerritoryCachePayload(upgraded, encoded);
  assert.ok(decodedPack);
  assert.equal(decodedPack.territory1550.cellId, pack1550.territory1550.cellId);

  // Simulate First Explorer (cache miss -> PUT) followed by Mariner #2 (cache hit -> GET)
  let storedPackBytes = null;
  let storedVisits = 0;
  const mockFetch = async (url, init = {}) => {
    if (url.includes('/landfall-discovery')) {
      if (!storedPackBytes) {
        return {
          ok: true,
          json: async () => ({ status: 'first_explorer', firstExplorer: true, visits: 1, hasOrthophoto: false }),
        };
      }
      storedVisits++;
      return {
        ok: true,
        json: async () => ({ status: 'cached', firstExplorer: false, visits: storedVisits, hasOrthophoto: false }),
      };
    }
    if (url.includes('/landfall-pack') && init.method === 'PUT') {
      storedPackBytes = new Uint8Array(init.body);
      storedVisits = 1;
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (url.includes('/landfall-pack')) {
      return {
        ok: Boolean(storedPackBytes),
        arrayBuffer: async () => storedPackBytes.buffer,
      };
    }
    return { ok: false };
  };

  let firstExplorerCalled = false;
  let upgradeReadyCalled = false;
  const firstRun = await runLandfallDiscoveryPipeline(upgraded, {
    fetchImpl: mockFetch,
    onFirstExplorer: () => { firstExplorerCalled = true; },
    onUpgradeReady: () => { upgradeReadyCalled = true; },
  });
  assert.equal(firstRun.status, 'first_explorer');
  assert.equal(firstExplorerCalled, true);
  assert.equal(upgradeReadyCalled, true);
  assert.ok(storedPackBytes instanceof Uint8Array);

  let cachedReadyVisits = 0;
  const secondRun = await runLandfallDiscoveryPipeline(upgraded, {
    fetchImpl: mockFetch,
    onCachedReady: (info) => { cachedReadyVisits = info.visits; },
  });
  assert.equal(secondRun.status, 'cached');
  assert.equal(cachedReadyVisits, 2);

  const { retargetForestPackToProcedural } = await import('../js/terrain.js');
  const fakeForestPack = {
    manifest: {
      prototypes: [
        { id: 0, crownRadius: 8, basalRadius: 1.1 },
        { id: 1, crownRadius: 9, basalRadius: 1.3 },
      ],
    },
  };
  const retargeted = retargetForestPackToProcedural(
    fakeForestPack,
    secondRun.upgradedPack,
    () => 12.0,
    { isMobile: true }
  );
  assert.equal(retargeted.maxRootCapacity, 16000);
  assert.ok(forestPackRoots(retargeted).length >= 12);
});

test('a full-resolution 513 grid is one uniform mesh with no inner-square seam, and a subtropical canopy has its palms', () => {
  const fullPack = generateProceduralCoastalPack({ latitude: 29.894, longitude: -81.312 }, { size: 513, biomeSize: 128, albedoSize: 128, vegetationCandidates: 4000 });
  assert.equal(fullPack.mesh.vertices.length, 513 * 513 * 8, 'Expected single uniform 513x513 vertex grid with zero inner-square subdivision seam');
  assert.ok(fullPack.vegetation.palms.length / 8 >= 200, `Expected abundant 3D palms across subtropical canopy, got ${fullPack.vegetation.palms.length / 8}`);
});

// A family's sizes are whole bays and bents of one cross-section: never a stretched one (js/old-world-buildings.js).
test('a waterfront type\'s larger sizes add bents, bays and naves without stretching, and every waterfront type is a sound mesh', () => {
  const ends = (key) => {
    const family = cityFamilyOf(CITY_TYPE[key]);
    return [buildType(family.from), buildType(family.from + family.count - 1)];
  };
  const [shortMole, longMole] = ends('PIER');
  assert.ok(longMole.triangleCount > shortMole.triangleCount + 180, 'a longer mole stands on more bents');
  assert.ok(Math.abs(longMole.bounds.max[1] - shortMole.bounds.max[1]) < 1e-4, 'and its deck stands no higher');
  const [shortQuay, longQuay] = ends('QUAY');
  assert.ok(longQuay.triangleCount > shortQuay.triangleCount, 'a longer quay has more bollards and landing stairs');
  // A quay over a river's mouth is the same wall on an arch to each bay: as long, its deck as high, open beneath.
  const [shortArches, longArches] = ends('QUAY_ARCH');
  assert.ok(longArches.triangleCount > shortArches.triangleCount, 'a longer quay over a river stands on more arches');
  for (const [plain, arches] of [[shortQuay, shortArches], [longQuay, longArches]]) {
    assert.ok(Math.abs(arches.bounds.max[1] - plain.bounds.max[1]) < 1e-4 && Math.abs((arches.bounds.max[0] - arches.bounds.min[0]) - (plain.bounds.max[0] - plain.bounds.min[0])) < 1e-4, 'and its deck is the quay\'s');
  }
  // Along its middle, under the deck and above the water, a plumb line meets stone only where it passes a pier.
  const blocked = (geom, x) => {
    const V = geom.vertices, I = geom.indices;
    for (let t = 0; t < I.length; t += 3) {
      const p = [0, 1, 2].map((k) => [V[I[t + k] * 8], V[I[t + k] * 8 + 1], V[I[t + k] * 8 + 2]]);
      // Does the level line along z at (x, y = 0.5) cross this triangle?
      const d = (a, b) => (a[0] - x) * (b[1] - 0.5) - (b[0] - x) * (a[1] - 0.5);
      const w = [d(p[1], p[2]), d(p[2], p[0]), d(p[0], p[1])];
      if ((w[0] > 0 && w[1] > 0 && w[2] > 0) || (w[0] < 0 && w[1] < 0 && w[2] < 0)) return true;
    }
    return false;
  };
  const bays = Math.round((longArches.bounds.max[0] - longArches.bounds.min[0] - 1.56) / CITY_QUAY.bay);
  for (let b = 0; b < bays; b++) {
    // (A hair off the middle, which a plain wall's facets may meet edge on.)
    const x = -bays * CITY_QUAY.bay / 2 + (b + 0.5) * CITY_QUAY.bay + 0.013;
    assert.ok(!blocked(longArches, x), `the river passes under arch ${b}`);
    assert.ok(blocked(longQuay, x), 'where the plain wall stops it');
    assert.ok(blocked(longArches, x - CITY_QUAY.bay / 2), `and stands on a pier beside it`);
  }

  // The arsenal's builder lays as many parallel naves as its breadth takes.
  const arsenal = (width) => buildCityTypeGeometry({ kind: 'royal_atarazanas_arsenal', width, length: 28, height: 8.4, foundationDepth: 4.5, materialKind: 11, roofPitch: 2.5 });
  assert.ok(arsenal(38).triangleCount > arsenal(16).triangleCount + 250, 'a broader arsenal iterates more parallel gabled halls');

  for (const key of ['QUAY', 'QUAY_ARCH', 'PIER', 'SLIPWAY', 'CAREENING_SHED', 'CUSTOMHOUSE', 'ARSENAL', 'WAREHOUSE']) assertSoundMesh(buildType(CITY_TYPE[key]), key);
});

test('coastline smoothing removes beach potholes, aligns regional swells, and stitches section-by-section maps seamlessly', async () => {
  const region = resolveGlobalCoastalRegion({ ...SPANISH_MAIN_1550_REGIONS.havana, size: 65, biomeSize: 64, albedoSize: 64 });
  const n = region.size;
  const noisyHeights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      // Diagonal shoreline with a hard -2.0m cliff step and artificial beach potholes
      const s = i + j - 60;
      noisyHeights[j * n + i] = s > 0 ? 1.8 + s * 0.12 : -2.0 - Math.abs(s) * 0.4;
    }
  }
  // Punch isolated potholes into the dry beach zone
  const potholeIdx1 = 34 * n + 30;
  const potholeIdx2 = 36 * n + 32;
  noisyHeights[potholeIdx1] = -0.8;
  noisyHeights[potholeIdx2] = 0.02;

  smoothCoastlineAndForeshoreBeaches(noisyHeights, region);
  assert.ok(noisyHeights[potholeIdx1] > 1.2, `Expected beach pothole 1 to be filled (>1.2m), got ${noisyHeights[potholeIdx1]}`);
  assert.ok(noisyHeights[potholeIdx2] > 1.4, `Expected beach pothole 2 to be filled (>1.4m), got ${noisyHeights[potholeIdx2]}`);
  // Verify first wet cell (30,30) and second wet cell (29,30) next to shoreline are graded gently rather than jumping to -2.0m..-2.4m
  const firstWetCell = noisyHeights[30 * n + 30];
  const secondWetCell = noisyHeights[30 * n + 29];
  assert.ok(firstWetCell > -0.65 && firstWetCell < 0.65, `Expected first wet cell on littoral ramp near 0m, got ${firstWetCell}`);
  assert.ok(secondWetCell > -1.25 && secondWetCell < firstWetCell, `Expected monotonic littoral ramp at second wet cell, got ${secondWetCell}`);

  // Verify regional swell and wind directions orient naturally to each port's shoreBearing
  const havanaSea = coastalSeaForRegion('havana', 'coast');
  const cartagenaSea = coastalSeaForRegion('cartagena', 'coast');
  const sabaSea = coastalSeaForRegion('saba', 'coast');
  assert.equal(sabaSea.swellDir, 22);
  assert.equal(havanaSea.swellDir, (SPANISH_MAIN_1550_REGIONS.havana.shoreBearing - 90 + 360) % 360);
  assert.equal(cartagenaSea.swellDir, (SPANISH_MAIN_1550_REGIONS.cartagena.shoreBearing - 90 + 360) % 360);
  const havanaUrl = coastalRegionStageURL('https://example.com/ocean.html', 'havana', 'coast', 'clear');
  assert.equal(Number(havanaUrl.searchParams.get('swellDir')), havanaSea.swellDir);
  assert.equal(Number(havanaUrl.searchParams.get('windDir')), havanaSea.windDir);

  // Verify section-by-section neighbor generation and C0/C1 border stitching
  const basePack = generateProceduralCoastalPack({
    ...SPANISH_MAIN_1550_REGIONS.havana,
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 1500,
  });
  const dirs = detectCoastalContinuationDirs(basePack.rawHeights || basePack.heights, basePack.region.size, basePack.region.shoreBearing);
  assert.ok(dirs.length >= 2, 'Expected coastal continuation detector to identify adjacent coastal sections');

  const getSectionAt = (sx, sz) => (sx === 0 && sz === 0 ? basePack : null);
  const eastSection = await generateCoastalNeighborSection(basePack, 1, 0, getSectionAt, {
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 800,
    useRealDEM: false,
  });
  assert.equal(eastSection.secX, 1);
  assert.equal(eastSection.secZ, 0);
  assert.equal(eastSection.region.x, basePack.region.x + basePack.region.span);
  assert.equal(eastSection.region.z, basePack.region.z);

  // Verify shared border (West edge i=0 of eastSection vs East edge i=n-1 of basePack) matches with < 0.05m tolerance
  const baseSrc = basePack.rawHeights || basePack.heights;
  for (let j = 4; j < n - 4; j++) {
    const hBaseEast = baseSrc[j * n + (n - 1)];
    const hNeighborWest = eastSection.heights[j * n + 0];
    assert.ok(
      Math.abs(hBaseEast - hNeighborWest) < 0.05,
      `Expected seamless border stitch at row ${j}: baseEast=${hBaseEast}, neighborWest=${hNeighborWest}`
    );
  }
  // Verify unconnected outer East border (i=n-1 of eastSection) tapers below sea level (<= -14m) so no square cliff ends in the ocean
  for (let j = 0; j < n; j++) {
    assert.ok(
      eastSection.heights[j * n + (n - 1)] <= -14,
      `Expected unconnected outer section boundary to round below sea level (<= -14m), got ${eastSection.heights[j * n + (n - 1)]}`
    );
  }

  // Verify multi-quad contiguity across cardinal + diagonal corner sections ((1,0), (0,1), (1,1) for Havana SE inland) with zero water trenches
  assert.ok(
    dirs.some(d => d.dx === 1 && d.dz === 1),
    'Expected detectCoastalContinuationDirs to include diagonal corner (1, 1) when East (1, 0) and South (0, 1) borders carry land'
  );
  const plannedSet = new Set(dirs.map(d => `${d.dx},${d.dz}`));
  const loadedMap = new Map([['0,0', basePack]]);
  const getMultiSectionAt = (sx, sz, includePlanned = false) => {
    const rec = loadedMap.get(`${sx},${sz}`);
    if (rec) return rec;
    if (includePlanned && plannedSet.has(`${sx},${sz}`)) return { planned: true, secX: sx, secZ: sz };
    return null;
  };
  const sec10 = await generateCoastalNeighborSection(basePack, 1, 0, getMultiSectionAt, {
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 800,
    useRealDEM: false,
  });
  loadedMap.set('1,0', sec10);
  const sec01 = await generateCoastalNeighborSection(basePack, 0, 1, getMultiSectionAt, {
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 800,
    useRealDEM: false,
  });
  loadedMap.set('0,1', sec01);
  const sec11 = await generateCoastalNeighborSection(basePack, 1, 1, getMultiSectionAt, {
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 800,
    useRealDEM: false,
  });
  loadedMap.set('1,1', sec11);

  // Check seam between (0, 1) East edge and (1, 1) West edge: must match within 0.05m and preserve inland elevation (> 2m) without any water trench
  for (let j = 6; j < n - 6; j++) {
    const hSouthEastEdge = sec01.heights[j * n + (n - 1)];
    const hCornerWestEdge = sec11.heights[j * n + 0];
    assert.ok(
      Math.abs(hSouthEastEdge - hCornerWestEdge) < 0.05,
      `Expected seamless stitch between (0,1) East and (1,1) West at row ${j}: ${hSouthEastEdge} vs ${hCornerWestEdge}`
    );
    assert.ok(
      hCornerWestEdge > 2.0,
      `Expected inland seam between (0,1) and (1,1) to stay above water (>2m, no water trench), got ${hCornerWestEdge} at row ${j}`
    );
  }

  // Verify 3D closed-canopy forest retargeting populates trees across extraSections as well as the center section
  const { retargetForestPackToProcedural } = await import('../js/terrain.js');
  const stubManifest = {
    bounds: [
      [-basePack.region.span * 0.5, 0, -basePack.region.span * 0.5],
      [basePack.region.span * 1.5, 180, basePack.region.span * 1.5],
    ],
    prototypes: [
      { id: 0, crownRadius: 8, basalRadius: 1.1 },
      { id: 1, crownRadius: 9, basalRadius: 1.3 },
    ],
  };
  const stubPack = {
    manifest: stubManifest,
    roots: new Float32Array(256 * 12),
    rootCount: 256,
    maxRootCapacity: 256,
  };
  const multiForest = retargetForestPackToProcedural(
    stubPack,
    basePack,
    () => 12.0,
    { isMobile: false, extraSections: [sec10, sec01, sec11], maxRootCapacity: 64000 }
  );
  let centerTrees = 0;
  let neighborTrees = 0;
  const halfSpan = basePack.region.span * 0.5;
  const multiRoots = forestPackRoots(multiForest);
  const totalRoots = multiRoots.length / 12;
  for (let i = 0; i < totalRoots; i++) {
    const x = multiRoots[i * 12 + 0];
    const z = multiRoots[i * 12 + 2];
    if (Math.abs(x - basePack.region.x) <= halfSpan && Math.abs(z - basePack.region.z) <= halfSpan) {
      centerTrees++;
    } else {
      neighborTrees++;
    }
  }
  assert.ok(centerTrees > 500, `Expected center section to have >500 3D forest roots, got ${centerTrees}`);
  assert.ok(neighborTrees > 1000, `Expected neighbor sections to have >1000 3D forest roots, got ${neighborTrees}`);
});

test('subtropical forest scenery pack, public NASA POWER climate lookup, and climate-driven species mix', async () => {
  // 1. Verify Köppen-Geiger climate classification and species weight mixes across global climate normals
  const af = classifyKoppenClimateFromNormals({
    latitude: 9.55,
    longitude: -79.65,
    monthlyTempC: [26.5, 26.8, 27.1, 27.3, 27.0, 26.8, 26.7, 26.7, 26.6, 26.4, 26.3, 26.4],
    monthlyPrecipMm: [140, 95, 85, 190, 340, 360, 380, 370, 350, 410, 460, 280],
    meanRelHumidityPct: 84,
  });
  assert.equal(af.koppenCode, 'Af');
  assert.equal(af.forestPackKind, 'subtropical');
  assert.ok(af.uplandForestWeights.ceiba > 0.30, 'Rainforest (Af) has high emergent Ceiba weight');

  const aw = classifyKoppenClimateFromNormals({
    latitude: 10.42,
    longitude: -75.55,
    monthlyTempC: [26.8, 27.0, 27.4, 28.0, 28.4, 28.4, 28.2, 28.2, 28.1, 27.8, 27.6, 27.1],
    monthlyPrecipMm: [4, 2, 5, 32, 115, 105, 95, 110, 130, 220, 145, 38],
    meanRelHumidityPct: 78,
  });
  assert.equal(aw.koppenCode, 'Aw');
  assert.equal(aw.forestPackKind, 'subtropical');
  assert.ok(
    aw.uplandForestWeights.palm > af.uplandForestWeights.palm,
    'Tropical savanna (Aw) increases drought-tolerant palm share vs wet rainforest (Af)'
  );

  const cfb = classifyKoppenClimateFromNormals({
    latitude: 50.8,
    longitude: -1.1,
    monthlyTempC: [5.2, 5.4, 7.2, 9.5, 12.8, 15.6, 17.8, 17.6, 15.1, 11.8, 8.1, 5.8],
    monthlyPrecipMm: [75, 55, 58, 52, 56, 54, 58, 65, 68, 88, 92, 84],
    meanRelHumidityPct: 79,
  });
  assert.equal(cfb.koppenCode, 'Cfb');
  assert.equal(cfb.forestPackKind, 'temperate');
  assert.ok(cfb.uplandForestWeights.oak > 0.25);

  // Québec's hard winters grow the northern wood: balsam fir first, tamarack in the bogs.
  const dfb = classifyKoppenClimateFromNormals({
    latitude: 46.8,
    longitude: -71.2,
    monthlyTempC: [-12.4, -10.6, -4.4, 3.4, 11.2, 16.6, 19.3, 18.0, 12.7, 6.2, -0.7, -8.6],
    monthlyPrecipMm: [87, 70, 78, 82, 104, 114, 118, 105, 112, 96, 99, 98],
    meanRelHumidityPct: 74,
  });
  assert.equal(dfb.forestPackKind, 'northern');
  assert.ok(Object.entries(dfb.uplandForestWeights).every(([species, w]) => species === 'fir' || w < dfb.uplandForestWeights.fir), 'fir leads the wood');
  assert.ok(dfb.lagoonMangroveWeights.larch > 0.3, 'tamarack fills the bogs');
  assert.ok(!('chestnut' in dfb.uplandForestWeights) && !('elm' in dfb.uplandForestWeights));

  // 2. Verify fetchPublicClimateProfile parses NASA POWER 30-year climatology JSON and falls back cleanly offline
  const mockNasaPowerResponse = {
    properties: {
      parameter: {
        T2M: {
          JAN: 25.7, FEB: 25.8, MAR: 26.2, APR: 26.8, MAY: 27.4, JUN: 27.6,
          JUL: 27.4, AUG: 27.5, SEP: 27.5, OCT: 27.1, NOV: 26.6, DEC: 26.0,
        },
        PRECTOTCORR: {
          JAN: 0.4, FEB: 0.3, MAR: 0.5, APR: 1.4, MAY: 3.9, JUN: 3.5,
          JUL: 3.1, AUG: 3.7, SEP: 4.4, OCT: 7.2, NOV: 4.8, DEC: 1.2,
        },
        RH2M: { ANN: 79.2 },
      },
    },
  };
  const liveProfile = await fetchPublicClimateProfile(10.423, -75.548, {
    fetchImpl: async () => ({
      ok: true,
      json: async () => mockNasaPowerResponse,
    }),
  });
  assert.equal(liveProfile.source, 'nasa-power-climatology');
  assert.equal(liveProfile.koppenCode, 'Aw');
  assert.equal(liveProfile.forestPackKind, 'subtropical');

  // 3. Load the subtropical forest scenery pack and verify all 4 tropical species
  const fetchLocalAsset = async (url) => {
    const buf = fs.readFileSync(url);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => ab,
      json: async () => JSON.parse(buf.toString('utf8')),
      blob: async () => new Blob([ab]),
    };
  };
  const subtropicalPack = await loadForestScenery({
    assets: SUBTROPICAL_FOREST_ASSETS,
    fetchAsset: fetchLocalAsset,
    decodeImage: async () => ({ width: 512, height: 512, close() {} }),
  });
  assert.deepEqual(
    subtropicalPack.manifest.prototypes.map((p) => p.species),
    ['royal_palm', 'palm', 'ceiba', 'mangrove']
  );

  // 4. Verify retargetForestPackToProcedural places all 4 subtropical species and adapts mix to climate
  const { retargetForestPackToProcedural } = await import('../js/terrain.js');
  const cartagenaBase = generateProceduralCoastalPack({
    ...SPANISH_MAIN_1550_REGIONS.cartagena,
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 4000,
  });
  const cartagena1550 = await runLandfallDiscoveryPipeline(cartagenaBase);
  const pack1550 = cartagena1550.upgradedPack;

  // Verify Cartagena 1550 rawHeights matches heights and detects North (0, -1), North-2 (0, -2), East (1, 0), and South (0, 1) continuations
  const cartagenaDirs = detectCoastalContinuationDirs(
    pack1550.rawHeights,
    pack1550.region.size,
    pack1550.region.shoreBearing
  );
  assert.ok(
    cartagenaDirs.some((d) => d.dx === 0 && d.dz === -1) &&
      cartagenaDirs.some((d) => d.dx === 0 && d.dz === -2),
    'Cartagena 1550 detects North (0, -1) and (0, -2) continuation quads on the left of the northeast view'
  );
  assert.ok(
    cartagenaDirs.some((d) => d.dx === 1 && d.dz === 0) &&
      cartagenaDirs.some((d) => d.dx === 1 && d.dz === -1),
    'Cartagena 1550 detects East (1, 0) and Northeast (1, -1) continuation quads'
  );

  const groundFn = (x, z) => terrainSample(pack1550.heights, x, z, pack1550.region);
  const retargetedAw = retargetForestPackToProcedural(subtropicalPack, pack1550, groundFn, {
    climateProfile: aw,
  });
  const retargetedAf = retargetForestPackToProcedural(subtropicalPack, pack1550, groundFn, {
    climateProfile: af,
  });

  const countsAw = Object.fromEntries(
    retargetedAw.manifest.prototypes.map((p) => [p.species, p.rootCount])
  );
  const countsAf = Object.fromEntries(
    retargetedAf.manifest.prototypes.map((p) => [p.species, p.rootCount])
  );
  for (const sp of ['royal_palm', 'palm', 'ceiba', 'mangrove']) {
    assert.ok(countsAw[sp] > 0, `Expected ${sp} to be placed in Cartagena subtropical forest, got ${countsAw[sp]}`);
  }
  const ceibaShareAf = countsAf.ceiba / Math.max(1, retargetedAf.manifest.rootCount);
  const ceibaShareAw = countsAw.ceiba / Math.max(1, retargetedAw.manifest.rootCount);
  assert.ok(
    ceibaShareAf > ceibaShareAw,
    `Expected humid rainforest (Af) to have higher Ceiba canopy fraction (${ceibaShareAf.toFixed(3)}) than dry savanna (Aw, ${ceibaShareAw.toFixed(3)})`
  );
});

test('deep-draft HMS Victory at Cartagena coast spawns with clear forward sea room, sails freely offshore, and runs aground at the beach', () => {
  const pack = generateProceduralCoastalPack({
    ...SPANISH_MAIN_1550_REGIONS.cartagena,
    size: 129,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 1500,
  });
  const victory = {
    length: 68,
    beam: 15.8,
    heading: 82,
    hydrodynamics: { draft: 8.8 },
  };
  const view = { ...pack.views.coast, heading: 82 };
  const start = safeLandfallStart(pack.heights, view, victory, pack.region);
  const boat = {
    ...victory,
    x: start.x,
    z: start.z,
    heading: 82,
    surgeVelocity: 4.0,
    leewayVelocity: 0.1,
  };
  // Advance 25 metres forward along heading 82°: must NOT falsely ground offshore
  const rad = (82 * Math.PI) / 180;
  const prevX = boat.x;
  const prevZ = boat.z;
  boat.x += Math.sin(rad) * 25;
  boat.z -= Math.cos(rad) * 25;
  const blockedOffshore = constrainIslandMotion(pack.heights, boat, prevX, prevZ, null, pack.region);
  assert.equal(blockedOffshore, false, 'HMS Victory sails freely offshore without hitting an invisible -9.8m contour wall');
  assert.equal(boat.aground, false);
  assert.ok(boat.surgeVelocity > 2.5, 'HMS Victory retains forward headway in navigable coastal water');

  // Now march shoreward until the hull reaches the actual beach/shoal and verify genuine grounding + refloating
  let grounded = false;
  const shoreRad = (pack.region.shoreBearing * Math.PI) / 180;
  const sx = Math.sin(shoreRad);
  const sz = -Math.cos(shoreRad);
  for (let step = 0; step < 300; step++) {
    const px = boat.x;
    const pz = boat.z;
    boat.x += sx * 8;
    boat.z += sz * 8;
    boat.surgeVelocity = 3.0;
    if (constrainIslandMotion(pack.heights, boat, px, pz, null, pack.region)) {
      grounded = true;
      assert.equal(boat.aground, true, 'Boat is marked aground when running onto the beach/shoal');
      assert.ok(Number.isFinite(boat.groundingRoll) && Number.isFinite(boat.groundingPitch));
      // Backing/steering offshore toward deeper water must allow refloating
      const gx = boat.x;
      const gz = boat.z;
      boat.x -= sx * 12;
      boat.z -= sz * 12;
      boat.surgeVelocity = -1.5;
      const blockedBackingOff = constrainIslandMotion(pack.heights, boat, gx, gz, null, pack.region);
      assert.equal(blockedBackingOff, false, 'Vessel can back or steer off a shoal into deeper water');
      break;
    }
  }
  assert.equal(grounded, true, 'HMS Victory genuinely runs aground when driven onto the Cartagena beach');
});

test('uncolonized 1550 coastlines (such as Boston) generate wilderness anchorages without Spanish colonial ports, while historical 1550 ports retain full fortifications', () => {
  assert.ok(HISTORICAL_1550_PORTS.length >= 25, 'historical 1550 port gazetteer includes c. 1550 colonial and Old World maritime hubs');
  assert.equal(hasHistorical1550ColonialPort(42.3601, -71.0589), false, 'Boston was uncolonized wilderness in 1550');
  assert.equal(hasHistorical1550ColonialPort(40.70, -74.01), false, 'New York Harbor was uncolonized wilderness in 1550');
  assert.equal(hasHistorical1550ColonialPort(10.423, -75.548), true, 'Cartagena de Indias was a fortified Spanish port in 1550');
  assert.equal(hasHistorical1550ColonialPort(38.707, -9.136), true, 'Lisbon was an Old World maritime port in 1550');

  const bostonPack = generateProceduralCoastalPack({
    name: 'Boston Harbor',
    latitude: 42.3601,
    longitude: -71.0589,
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 3000,
  });

  assert.equal(bostonPack.region.hasColonialPort, false);
  assert.equal(bostonPack.region.settlementKind, 'wilderness-anchorage');
  assert.equal(bostonPack.region.portType, 'wilderness-anchorage');
  assert.equal(bostonPack.port.hasColonialPort, false);
  assert.equal(bostonPack.port.settlementKind, 'wilderness-anchorage');
  assert.equal(bostonPack.port.hasIndigenousSettlement, true, '1550 Boston has a pre-epidemic New England Abenaki/Algonquian village');
  assert.equal(bostonPack.port.indigenousSettlement.cultureId, 'abenaki-algonquian');
  assert.equal(bostonPack.port.clearRadius, 0, 'no circular cobblestone plaza or colonial forest clearing around 1550 Boston');
  assert.ok(bostonPack.port.berth.depth >= 4.5, 'wilderness coast still locates a safe natural anchorage berth');
  assert.ok(Number.isFinite(bostonPack.views.coast.x) && Number.isFinite(bostonPack.views.coast.z));

  // Verify truly uninhabited pelagic islands (such as Bermuda in 1550) have neither colonial nor indigenous settlements
  const bermudaPack = generateProceduralCoastalPack({
    name: 'Bermuda',
    latitude: 32.3078,
    longitude: -64.7505,
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 1200,
  });
  assert.equal(bermudaPack.port.hasColonialPort, false);
  assert.equal(bermudaPack.port.hasIndigenousSettlement, false, 'Bermuda was uninhabited before 1609');
  assert.equal(bermudaPack.port.instances.length, 0);
  assert.deepEqual(bermudaPack.port.waterfront, [], 'nobody built at the water');

  // Verify 1550 territory cache roundtrip preserves schemaVersion 2 & wilderness-anchorage metadata,
  // while legacy v1 cached payloads (from before wilderness gating) are rejected so flattened Plaza Mayor pads are not reused.
  const upgradedBoston = build1550HistoricalTerritoryPack(bostonPack);
  assert.equal(upgradedBoston.territory1550.schemaVersion, 2);
  assert.equal(upgradedBoston.territory1550.hasColonialPort, false);
  assert.equal(upgradedBoston.territory1550.settlementKind, 'wilderness-anchorage');
  assert.equal(upgradedBoston.port.hasColonialPort, false);
  assert.equal(upgradedBoston.port.hasIndigenousSettlement, true);

  const v2Bytes = encode1550TerritoryCachePayload(upgradedBoston);
  const decodedV2 = apply1550TerritoryCachePayload(bostonPack, v2Bytes);
  assert.ok(decodedV2, 'schemaVersion 2 wilderness cache payload is accepted');
  assert.equal(decodedV2.port.hasColonialPort, false);
  assert.equal(decodedV2.port.hasIndigenousSettlement, true);

  const legacyPack = {
    ...upgradedBoston,
    territory1550: { ...upgradedBoston.territory1550, schemaVersion: undefined },
  };
  const legacyV1Bytes = encode1550TerritoryCachePayload(legacyPack);
  const decodedLegacy = apply1550TerritoryCachePayload(bostonPack, legacyV1Bytes);
  assert.equal(decodedLegacy, null, 'legacy v1 cached heightfield is rejected for wilderness anchorages');

  // Verify historical 1550 Old World / Spanish Main coordinates resolved purely by lat/lon still place full ports
  const lisbonPack = generateProceduralCoastalPack({
    name: 'Lisbon Tagus Approach',
    latitude: 38.707,
    longitude: -9.136,
    size: 65,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 2000,
  });
  assert.equal(lisbonPack.region.hasColonialPort, true);
  assert.equal(lisbonPack.region.settlementKind, 'colonial-port');
});

test('scenery pass: beach wet sand, stratified stone, baked distant canopy domes, and multi-tier tree LOD shaders', async () => {
  const { TERRAIN_LAND } = await import('../js/wgsl/terrain.js');
  const { forestContinuumMaterial } = await import('../js/wgsl/forest-continuum.js');

  // Verify WGSL terrain shader includes wet-film Fresnel reflection, active wave-swash film, capillary damp sand,
  // dual-scale wave/wind beach ripples, stepped cliff strata, and derivative-filtered baked canopy crown domes
  assert.match(TERRAIN_LAND, /waterFilm/);
  assert.match(TERRAIN_LAND, /capillaryZone/);
  assert.match(TERRAIN_LAND, /waveRipple/);
  assert.match(TERRAIN_LAND, /windRipple/);
  assert.match(TERRAIN_LAND, /ledgeStep/);
  assert.match(TERRAIN_LAND, /cragFacet/);
  assert.match(TERRAIN_LAND, /crownBillow/);
  assert.match(TERRAIN_LAND, /crownGap/);
  assert.match(TERRAIN_LAND, /skyRefl/);

  // Trees near and far are the one continuum's (js/wgsl/forest-continuum.js): each leaf cut by its own sample mask.
  assert.match(forestContinuumMaterial('').wgsl(), /forestLeafSampleMask/);
});

test('colony growth year-by-year and era-by-era (1550–1689): founding dates, stage progression, fortifications, chart knowledge, and 17th-century encounters', async () => {
  const { classify1550Knowledge } = await import('../js/voyage/chart-drawer.js');
  const { pickEncounterArchetype } = await import('../js/voyage/encounters.js');

  // 1. Colonial eras cover 1550 through 1689 and resolve by year or era ID
  assert.equal(COLONIAL_ERAS.length, 5);
  assert.equal(resolveColonialEra(1550).id, 'hapsburg-conquistador');
  assert.equal(resolveColonialEra(1595).id, 'iberian-union-antonelli');
  assert.equal(resolveColonialEra(1635).id, 'atlantic-planting');
  assert.equal(resolveColonialEra(1660).id, 'buccaneer-commonwealth');
  assert.equal(resolveColonialEra(1682).id, 'high-buccaneer-1680s');
  assert.equal(resolveColonialEra('high-buccaneer-1680s').year, 1680);

  // 2. Post-1550 colonial ports: Boston (founded 1630) grows from wilderness (1550..1625) -> outpost (1632) -> settlement (1655) -> citadel-metropolis (1680)
  const bostonCoord = { name: 'Boston Harbor', latitude: 42.3601, longitude: -71.0589 };
  const gridOpts = { size: 65, biomeSize: 64, albedoSize: 64, vegetationCandidates: 1200 };

  const boston1550 = generateProceduralCoastalPack({ ...bostonCoord, year: 1550, ...gridOpts });
  assert.equal(boston1550.region.hasColonialPort, false);
  assert.equal(boston1550.region.colonyGrowth.stage, 'wilderness');
  assert.equal(boston1550.port.hasIndigenousSettlement, true);
  assert.equal(boston1550.port.fortificationTier, 0);

  const boston1632 = generateProceduralCoastalPack({ ...bostonCoord, year: 1632, ...gridOpts });
  assert.equal(boston1632.region.hasColonialPort, true);
  assert.equal(boston1632.region.colonyGrowth.stage, 'outpost');
  assert.equal(boston1632.port.fortificationTier, 1);

  const boston1655 = generateProceduralCoastalPack({ ...bostonCoord, year: 1655, ...gridOpts });
  assert.equal(boston1655.region.colonyGrowth.stage, 'settlement');
  assert.equal(boston1655.port.fortificationTier, 2);

  const boston1680 = generateProceduralCoastalPack({ ...bostonCoord, year: 1680, ...gridOpts });
  assert.equal(boston1680.region.colonyGrowth.stage, 'citadel-metropolis');
  assert.equal(boston1680.port.fortificationTier, 4);

  // 3. Port Royal, Jamaica (founded 1655) is wilderness in 1600, outpost in 1658, and buccaneer metropolis by 1680
  const portRoyal1600 = resolveGlobalCoastalRegion({ id: 'port-royal', year: 1600 });
  assert.equal(portRoyal1600.hasColonialPort, false);
  assert.equal(portRoyal1600.colonyGrowth.stage, 'wilderness');

  const portRoyal1658 = resolveGlobalCoastalRegion({ id: 'port-royal', year: 1658 });
  assert.equal(portRoyal1658.hasColonialPort, true);
  assert.equal(portRoyal1658.colonyGrowth.stage, 'outpost');

  const portRoyal1680 = generateProceduralCoastalPack({ id: 'port-royal', year: 1680, ...gridOpts });
  assert.equal(portRoyal1680.region.hasColonialPort, true);
  assert.equal(portRoyal1680.region.colonyGrowth.stage, 'citadel-metropolis');
  assert.equal(portRoyal1680.port.fortificationTier, 4);

  // 4. Historical port supersession: Nombre de Dios (1510–1596) vs Portobelo (founded 1597)
  const nombre1550 = resolveGlobalCoastalRegion({ latitude: 9.58, longitude: -79.47, year: 1550 });
  const portobelo1550 = resolveGlobalCoastalRegion({ id: 'portobelo', year: 1550 });
  assert.equal(nombre1550.hasColonialPort, true);
  assert.equal(portobelo1550.hasColonialPort, false, 'Portobelo is uncolonized before 1597');

  const nombre1615 = resolveGlobalCoastalRegion({ latitude: 9.58, longitude: -79.47, year: 1615 });
  const portobelo1615 = resolveGlobalCoastalRegion({ id: 'portobelo', year: 1615 });
  assert.equal(nombre1615.colonyGrowth.stage, 'outpost', 'Nombre de Dios decayed after 1596 Drake raid');
  assert.equal(portobelo1615.hasColonialPort, true);
  assert.equal(portobelo1615.colonyGrowth.stage, 'fortified-port');

  // 5. Curated Spanish Main ports (Cartagena & Havana) expand year-by-year from 1550 to 1680
  const cartagena1550 = generateProceduralCoastalPack({ id: 'cartagena', year: 1550, ...gridOpts });
  const cartagena1605 = generateProceduralCoastalPack({ id: 'cartagena', year: 1605, ...gridOpts });
  const cartagena1680 = generateProceduralCoastalPack({ id: 'cartagena', year: 1680, ...gridOpts });
  assert.equal(cartagena1550.port.stage, 'fortified-port');
  assert.equal(cartagena1550.port.fortificationTier, 2);
  assert.equal(cartagena1605.port.stage, 'fortified-port');
  assert.equal(cartagena1605.port.fortificationTier, 3);
  assert.equal(cartagena1680.port.stage, 'citadel-metropolis');
  assert.equal(cartagena1680.port.fortificationTier, 4);

  // 6. Chart knowledge progresses from 1550 to 1680 (Manila 1565+, Cape Horn 1616+, New Holland 1644+)
  assert.equal(classify1550Knowledge(14.6, 120.98, 1550), 'rumoured');
  assert.equal(classify1550Knowledge(14.6, 120.98, 1580), 'known');
  assert.equal(classify1550Knowledge(-55.98, -67.27, 1550), 'rumoured');
  assert.equal(classify1550Knowledge(-55.98, -67.27, 1625), 'known');
  assert.equal(classify1550Knowledge(-20.0, 118.0, 1550), 'unknown');
  assert.equal(classify1550Knowledge(-20.0, 118.0, 1620), 'rumoured');
  assert.equal(classify1550Knowledge(-20.0, 118.0, 1660), 'known');

  // 7. Encounter archetypes include 17th-century buccaneers, Dutch fluyts, and English galleons in later eras
  const seen1550 = new Set();
  const seen1675 = new Set();
  for (let i = 0; i < 40; i++) {
    const r = () => ((i * 37 + 11) % 100) / 100;
    seen1550.add(pickEncounterArchetype(18.0, -76.0, r, 1550).id);
    seen1675.add(pickEncounterArchetype(18.0, -76.0, r, 1675).id);
  }
  assert.equal(seen1550.has('buccaneer-sloop'), false, 'no 17th-century buccaneer sloops in 1550');
  assert.equal(seen1675.has('buccaneer-sloop'), true, 'buccaneer sloops appear in Caribbean by 1675');
});

test('Native American settlements, regional structures, demographic collapse timelines (1492–1689), and 3D male/female models', async () => {
  const { loadCrewGLB } = await import('../js/gltf.js');
  const { createIndigenousCrewModels, createCompany } = await import('../js/crew.js');

  assert.equal(INDIGENOUS_CULTURE_REGIONS.length, 10, 'all 10 regional Indigenous culture zones defined (9 Americas + Hawaiʻi)');

  // 1b. Hawaiian First Contact (Jan 1778, Waimea Bay, Kauaʻi)
  const waimea1778 = computeIndigenousSettlementProfile({ latitude: 21.953, longitude: -159.669 }, 1778);
  assert.equal(waimea1778.cultureId, 'polynesian-hawaii');
  assert.equal(waimea1778.hasIndigenousSettlement, true);
  assert.ok(waimea1778.retention >= 0.95, 'Hawaiian ahupuaʻa thriving at Jan 1778 First Contact');

  // 2. Taíno Greater Antilles demographic trajectory: dense cacicazgos in 1492 vs rapid post-conquest collapse by 1550
  const xaragua1492 = computeIndigenousSettlementProfile({ latitude: 18.52, longitude: -72.34 }, 1492);
  const xaragua1550 = computeIndigenousSettlementProfile({ latitude: 18.52, longitude: -72.34 }, 1550);
  assert.equal(xaragua1492.cultureId, 'taino-greater-antilles');
  assert.equal(xaragua1492.hasIndigenousSettlement, true);
  assert.ok(xaragua1492.retention >= 0.90, 'Taíno population at peak in 1492');
  assert.ok(xaragua1492.buildingCount >= 8, '1492 Taíno cacicazgo places full caney, bohíos, and batey court');
  assert.match(xaragua1492.settlementStyle, /Caney.*Bohíos.*Batey/i);
  assert.match(xaragua1492.architectureLabel, /caney.*bohíos/i);
  assert.ok(xaragua1550.retention <= 0.12, 'Taíno population collapsed rapidly by 1550');

  // 3. New England Abenaki / Massachusett / Wampanoag timeline:
  // Dense pre-epidemic villages (1492–1615) -> 1616–1619 epidemic -> post-1620 colonial co-option in Massachusetts,
  // while northern Abenaki homelands in Maine remain active Native American settlements into the mid-17th century.
  const mass1550 = computeIndigenousSettlementProfile({ latitude: 42.3601, longitude: -71.0589 }, 1550);
  const mass1614 = computeIndigenousSettlementProfile({ latitude: 42.3601, longitude: -71.0589 }, 1614);
  const mass1619 = computeIndigenousSettlementProfile({ latitude: 42.3601, longitude: -71.0589 }, 1619);
  const mass1635 = computeIndigenousSettlementProfile({ latitude: 42.3601, longitude: -71.0589 }, 1635);
  assert.equal(mass1550.cultureId, 'abenaki-algonquian');
  assert.equal(mass1550.hasIndigenousSettlement, true);
  assert.ok(mass1550.retention >= 0.90 && mass1614.retention >= 0.85, 'New England Native American villages thrive prior to 1616');
  assert.match(mass1550.settlementStyle, /Wigwam|Longhouse/i);
  assert.ok(mass1619.retention < 0.45, '1616–1619 Great Dying epidemic sharply reduces coastal Massachusetts population');
  assert.equal(mass1635.hasIndigenousSettlement, false, 'post-1620 colonial port co-opts Boston Harbor by 1635');

  const maineAbenaki1645 = computeIndigenousSettlementProfile({ latitude: 43.92, longitude: -69.65 }, 1645);
  assert.equal(maineAbenaki1645.cultureId, 'abenaki-algonquian');
  assert.equal(maineAbenaki1645.hasIndigenousSettlement, true, 'northern Abenaki villages in Maine persist in 1645');
  assert.match(maineAbenaki1645.settlementStyle, /Wigwam|Longhouse/i);

  // 4. Kalinago Lesser Antilles, Maya Yucatán, Tupinambá Brazil, and Maracaibo Palafitos
  const dominica1620 = computeIndigenousSettlementProfile({ latitude: 15.41, longitude: -61.37 }, 1620);
  assert.equal(dominica1620.cultureId, 'kalinago-lesser-antilles');
  assert.equal(dominica1620.hasIndigenousSettlement, true);
  assert.ok(dominica1620.retention >= 0.75, 'Kalinago stronghold islands retain strong population through 1620');
  assert.match(dominica1620.settlementStyle, /Carbet/i);

  const tulum1518 = computeIndigenousSettlementProfile({ latitude: 20.21, longitude: -87.46 }, 1518);
  assert.equal(tulum1518.cultureId, 'maya-mesoamerica-coast');
  assert.equal(tulum1518.hasIndigenousSettlement, true);
  assert.match(tulum1518.settlementStyle, /Maya|Shrine|Limestone|Na/i);

  const bahia1510 = computeIndigenousSettlementProfile({ latitude: -16.40, longitude: -39.05 }, 1510);
  assert.equal(bahia1510.cultureId, 'tupinamba-brazil-guiana');
  assert.equal(bahia1510.hasIndigenousSettlement, true);
  assert.match(bahia1510.settlementStyle, /Oca|Longhouse/i);

  const maracaibo1505 = computeIndigenousSettlementProfile({ latitude: 10.65, longitude: -71.60 }, 1505);
  assert.equal(maracaibo1505.cultureId, 'tierra-firme-carib-arawak');
  assert.equal(maracaibo1505.hasIndigenousSettlement, true);
  assert.match(maracaibo1505.settlementStyle, /Palafito|Stilt/i);

  // 5. Native American male & female 3D character models and shore village garrison
  const maleBase = loadCrewGLB(fs.readFileSync('assets/crew/sailor-classic.glb').buffer);
  const femaleBase = loadCrewGLB(fs.readFileSync('assets/crew/sailor-female-classic.glb').buffer);
  const [indigMale, indigFemale] = createIndigenousCrewModels([maleBase, femaleBase]);

  assert.equal(indigMale.sex, 'male');
  assert.equal(indigMale.indigenous, true);
  assert.equal(indigMale.modelVariant, 'indigenous-male');
  assert.ok(indigMale.vertexCount > maleBase.vertices.byteLength / 60, 'indigenous male model appends 3D headband, feathers, braids, and pectoral collar');
  assert.ok(indigMale.accessoryTriangleCount >= 80);
  assert.equal(indigMale.lods, undefined, 'drawn whole: the continuum is the only simplification');

  assert.equal(indigFemale.sex, 'female');
  assert.equal(indigFemale.indigenous, true);
  assert.equal(indigFemale.modelVariant, 'indigenous-female');
  assert.ok(indigFemale.vertexCount > femaleBase.vertices.byteLength / 60, 'indigenous female model appends 3D headband, feathers, braids, and pectoral collar');
  assert.ok(indigFemale.accessoryTriangleCount >= 80);
  assert.equal(indigFemale.lods, undefined, 'drawn whole: the continuum is the only simplification');

  // Verify Taíno dugout canoe company uses indigenous crew appearance and equal strength
  const canoeCompany = createCompany(undefined, 'taino-canoe');
  assert.equal(canoeCompany.indigenousAttire, true);
  assert.ok(canoeCompany.crew.every(s => s.indigenous === true && s.attireTheme === 'indigenous' && s.strength === 1.0));
});

test('rogue liberator path strengthens Native American settlements through trade, medicine, arms & defense into Sovereign Indigenous Polities', async () => {
  const { SHIP_COLORS } = await import('../js/ship-colors.js');
  assert.ok(SHIP_COLORS['indigenous-confederacy'], 'Expected indigenous-confederacy ship colors');
  assert.equal(SHIP_COLORS['indigenous-confederacy'].code, 9);

  resetActiveIndigenousSovereigntyState();
  try {
    // 1. Baseline 1650 Boston (Shawmut Peninsula) without player intervention is colonized by England
    const baselineBoston1650 = resolveGlobalCoastalRegion({
      id: 'boston',
      name: 'Boston',
      latitude: 42.3601,
      longitude: -71.0589,
      year: 1650,
    });
    assert.equal(baselineBoston1650.hasColonialPort, true);
    assert.equal(baselineBoston1650.indigenousSettlement.hasIndigenousSettlement, false);

    // 2. Player goes rogue, trades with the Wabanaki Confederacy, shares epidemic quarantine, arms the village, and defends against colonizers
    const sovState = getActiveIndigenousSovereigntyState();
    const r1 = applyIndigenousSupportAction('abenaki-algonquian', 'go-rogue', sovState);
    assert.equal(r1.ok, true);
    assert.equal(sovState.allegiance, 'rogue-liberator');

    applyIndigenousSupportAction('abenaki-algonquian', 'trade', sovState);
    applyIndigenousSupportAction('abenaki-algonquian', 'share-medicine', sovState);
    const rArm = applyIndigenousSupportAction('abenaki-algonquian', 'arm-settlement', sovState, { cannonCount: 6 });
    assert.equal(rArm.record.fortified, true);
    assert.equal(rArm.record.resistsColonization, true);

    const rDef = applyIndigenousSupportAction('abenaki-algonquian', 'defend-settlement', sovState);
    assert.equal(rDef.record.isSovereignPolity, true);
    assert.equal(rDef.record.polityTier, 'sovereign-polity');

    // 3. Now 1650 Shawmut Peninsula (Boston) repels European colonization and stands as a Sovereign Indigenous Polity!
    const sovereignShawmut1650 = resolveGlobalCoastalRegion({
      id: 'boston',
      latitude: 42.3601,
      longitude: -71.0589,
      year: 1650,
    });
    assert.equal(sovereignShawmut1650.hasColonialPort, false, 'Sovereign Wabanaki Confederacy prevents colonial port takeover in 1650');
    assert.equal(sovereignShawmut1650.settlementKind, 'sovereign-indigenous-polity');
    assert.equal(sovereignShawmut1650.sovereignPolity, true);
    assert.equal(sovereignShawmut1650.indigenousSettlement.hasIndigenousSettlement, true);
    assert.equal(sovereignShawmut1650.indigenousSettlement.isSovereignPolity, true);
    assert.ok(sovereignShawmut1650.indigenousSettlement.retention >= 0.90, 'Quarantine + trade + defense preserves >90% population');

    // 4. Generate the 3D coastal pack for the Sovereign Indigenous Polity and verify structures & Native American artillery garrison
    const sovPack = generateProceduralCoastalPack({
      id: 'boston',
      latitude: 42.3601,
      longitude: -71.0589,
      year: 1650,
      size: 65,
      biomeSize: 64,
      albedoSize: 64,
      vegetationCandidates: 900,
    });
    assert.equal(sovPack.port.sovereignPolity, true);
    assert.equal(sovPack.port.stage, 'sovereign-polity');
    // Its village and its works are its board's to found in its own manner: the port stamps none of its own.
    assert.deepEqual(sovPack.port.instances, []);

    // 5. Verify Taíno Cacicazgo in Greater Antilles persists in 1550 when strengthened via quarantine & trade
    applyIndigenousSupportAction('taino-greater-antilles', 'share-medicine', sovState);
    applyIndigenousSupportAction('taino-greater-antilles', 'trade', sovState);
    applyIndigenousSupportAction('taino-greater-antilles', 'gift-prize', sovState);
    const taino1550 = computeIndigenousSettlementProfile({ latitude: 19.95, longitude: -75.85 }, 1550);
    assert.equal(taino1550.hasIndigenousSettlement, true);
    assert.equal(taino1550.resistsColonization, true);
    assert.ok(taino1550.retention >= 0.85, `Expected strengthened Taíno Cacicazgo retention >= 0.85 in 1550, got ${taino1550.retention}`);

    // 6. Verify compact URL state serialization & restoration
    const serialized = serializeIndigenousSovereignty(sovState);
    assert.ok(serialized && serialized.allegiance === 'rogue-liberator');
    const restored = restoreIndigenousSovereignty(serialized);
    assert.equal(restored.allegiance, 'rogue-liberator');
    assert.equal(restored.regions['abenaki-algonquian'].isSovereignPolity, true);
    assert.equal(restored.regions['taino-greater-antilles'].resistsColonization, true);
  } finally {
    resetActiveIndigenousSovereigntyState();
  }
});

test('Santa María stern colors clear rear mizzen-lateen sail across all wind angles and port building geometry/shaders prevent interference stripes', async () => {
  const { sternEnsignDesignStation, crowsNestDesignStation } = await import('../js/boat.js');
  const { createShipAssetCache } = await import('../js/ship-mesh.js');
  const { TERRAIN_LAND, TERRAIN_CITY, TERRAIN_FILTERING } = await import('../js/wgsl/terrain.js');

  // 1. Verify Santa María, Pinta, Niña, and Victory stern ensign stations sit abaft the aftmost sail clew
  for (const modelId of ['santa-maria', 'pinta', 'nina', 'victory']) {
    const stern = sternEnsignDesignStation({ modelId });
    assert.ok(
      stern.z >= stern.aftSailZ + 0.18,
      `${modelId} stern ensign base (${stern.z.toFixed(2)}) must sit clear abaft aftmost sail (${stern.aftSailZ.toFixed(2)})`
    );
  }

  // 2. Verify Santa María crow's nest sits at the mainmast top below the main-topsail (y ~ 8.02) rather than inside the topsail
  const smNest = crowsNestDesignStation({ modelId: 'santa-maria' });
  assert.ok(smNest.y >= 7.8 && smNest.y <= 8.2, `Santa María crow's nest (${smNest.y}) sits between main-course (8.0) and main-topsail (8.6)`);

  // 3. Verify stern ensign cloth vertices (mode 2) stay strictly abaft Santa María's mizzen-lateen (z = 6.10) across 0..360° winds
  const smStern = sternEnsignDesignStation({ modelId: 'santa-maria' });
  const rake = 0.58;
  for (let deg = 0; deg < 360; deg += 15) {
    const rad = (deg * Math.PI) / 180;
    const windRight = Math.sin(rad);
    const windAft = Math.cos(rad);
    const ensignAft = Math.max(0.42, windAft);
    const ensignLateral = Math.abs(windRight) < 0.25 && windAft < 0.0 ? 0.38 : windRight;
    const streamLen = Math.hypot(ensignLateral, ensignAft) || 1;
    const streamZ = ensignAft / streamLen;
    for (const u of [0, 0.5, 1.0]) {
      for (const v of [0, 0.5, 1.0]) {
        const hoistTop = smStern.y + 2.38;
        const hoistBottom = hoistTop - 1.55;
        const hoistY = hoistBottom + (hoistTop - hoistBottom) * v;
        const hoistZ = smStern.z + (hoistY - smStern.y) * rake;
        const clothZ = hoistZ + streamZ * (u * 2.25);
        assert.ok(
          clothZ > smStern.aftSailZ + 0.5,
          `Santa María stern ensign z (${clothZ.toFixed(2)}) must remain well abaft mizzen-lateen (${smStern.aftSailZ}) at wind ${deg}°`
        );
      }
    }
  }

  // 4. Verify the stern flagstaff in her assembly (oak, in her colours' group) has the matching 0.58 aft rake
  const sm = createShipAssetCache().get('santa-maria'), colours = sm.groups.find((g) => g.id === 'flag.colours');
  let maxStaffZ = -Infinity;
  for (let i = colours.firstVertex; i < colours.firstVertex + colours.vertexCount; i++) {
    const v = sm.indices[i] * 9;
    if (Math.floor(sm.vertices[v + 6]) === 1) maxStaffZ = Math.max(maxStaffZ, sm.vertices[v + 2] - smStern.z);
  }
  assert.ok(maxStaffZ >= 1.40, `Stern flagstaff top reaches z >= 1.40 aft of base (got ${maxStaffZ.toFixed(2)})`);

  // 5. Verify TERRAIN_FILTERING, TERRAIN_LAND and TERRAIN_CITY band-limit building materials with landFilteredWave, landFilteredCourse & landFilteredBump
  assert.ok(TERRAIN_FILTERING.includes('fn landFilteredWave('), 'TERRAIN_FILTERING defines landFilteredWave');
  assert.ok(TERRAIN_FILTERING.includes('fn landFilteredCourse('), 'TERRAIN_FILTERING defines landFilteredCourse');
  assert.ok(TERRAIN_CITY.includes('let flute=landFilteredWave('), 'Kind 13 terracotta roof tiles use landFilteredWave');
  assert.ok(TERRAIN_CITY.includes('let courseWave=landFilteredCourse('), 'Kind 13 terracotta roof courses use landFilteredCourse');
  assert.ok(!TERRAIN_LAND.includes('if(in.kind.x<2.5){n=landFilteredBump') && !TERRAIN_CITY.includes('if(in.kind.x<2.5){n=landFilteredBump'), 'All terrain and building kinds use landFilteredBump');

  // 6. Verify the customhouse's builder steps its arch_vault (kind 14) proud of its outer walls (kind 12)
  const geom = buildType(CITY_TYPE.CUSTOMHOUSE);
  const v = geom.vertices;
  const idx = geom.indices;
  let coplanarArchWallCount = 0;
  for (const part of geom.groups) {
    if (!part.id.includes('arch_vault')) continue;
    for (const wallPart of geom.groups) {
      if (wallPart.instanceIndex !== part.instanceIndex || wallPart.id === part.id) continue;
      const i0 = idx[part.firstIndex] * 8;
      const k0 = Math.round(v[i0 + 6]);
      const j0 = idx[wallPart.firstIndex] * 8;
      const kw = Math.round(v[j0 + 6]);
      if (k0 === 14 && kw === 12) {
        const nx = v[i0 + 3], ny = v[i0 + 4], nz = v[i0 + 5];
        const wnx = v[j0 + 3], wny = v[j0 + 4], wnz = v[j0 + 5];
        if (nx * wnx + ny * wny + nz * wnz > 0.999) {
          const dArch = nx * v[i0] + ny * v[i0 + 1] + nz * v[i0 + 2];
          const dWall = wnx * v[j0] + wny * v[j0 + 1] + wnz * v[j0 + 2];
          if (Math.abs(dArch - dWall) < 0.01) coplanarArchWallCount++;
        }
      }
    }
  }
  assert.equal(coplanarArchWallCount, 0, 'arch_vault (kind 14) faces are stepped proud of stucco walls (kind 12) with zero coplanar z-fighting');
});

test('Landfall dropdown exposes curated scenarios, Native American villages, and full 1492–1689 port gazetteer with valid URLs', async () => {
  const { LANDFALL_SCENARIOS, INDIGENOUS_VILLAGE_PRESETS, scenarioStageURL } = await import('../js/landfall.js');
  assert.ok(LANDFALL_SCENARIOS.length >= 14, 'Exposes at least 14 curated playable & viewing scenarios');
  assert.ok(INDIGENOUS_VILLAGE_PRESETS.length >= 9, 'Exposes Native American village presets across all 9 culture regions');

  for (const r of Object.values(SPANISH_MAIN_1550_REGIONS)) {
    assert.ok(typeof r.subtitle === 'string' && r.subtitle.length > 3, `${r.id} has a descriptive subtitle`);
  }

  for (const sc of LANDFALL_SCENARIOS) {
    const url = scenarioStageURL('https://sixcailloux.com/waterworld/?state=old&cam=1,2,3', sc.id);
    assert.equal(url.searchParams.get('scenarioPreset'), sc.id);
    assert.equal(url.searchParams.has('state'), false, 'scenarioStageURL strips stale state');
    assert.equal(url.searchParams.has('cam'), false, 'scenarioStageURL strips stale camera override');
    if (sc.ship) assert.equal(url.searchParams.get('ship'), sc.ship);
    if (sc.broadside) assert.equal(url.searchParams.get('broadside'), '1');
    if (sc.sovereignPolity) assert.equal(url.searchParams.get('sovereignPolity'), sc.sovereignPolity);
  }
});

test('Jamestown (1610 & 1650) stands in temperate broadleaf forest with zero palm trees', () => {
  const jamestown1610 = generateProceduralCoastalPack({
    id: 'jamestown',
    year: 1610,
    size: 65,
    biomeSize: 32,
    albedoSize: 32,
    vegetationCandidates: 1800,
  });

  // Virginia (37.208°N) is temperate broadleaf forest with zero palm trees. Its town and fort are its board's.
  assert.equal(jamestown1610.region.climate, 'temperate');
  assert.equal(jamestown1610.climateProfile.forestPackKind, 'temperate');
  assert.equal(jamestown1610.vegetation.stats.palmCount, 0, 'Jamestown Virginia must have 0 palm trees');
  assert.equal(jamestown1610.vegetation.palms.length, 0);

  // Mature Jamestown (1650 New Towne) keeps the same forest.
  const jamestown1650 = generateProceduralCoastalPack({
    id: 'jamestown',
    year: 1650,
    size: 65,
    biomeSize: 32,
    albedoSize: 32,
    vegetationCandidates: 1200,
  });
  assert.equal(jamestown1650.vegetation.stats.palmCount, 0);
});

test('all LANDFALL_SCENARIOS, INDIGENOUS_VILLAGE_PRESETS, and post-smooth coastlines spawn ships in navigable water inside the resident grid', () => {
  const vesselsToTest = [
    { name: 'Caravel', length: 20, beam: 6, hydrodynamics: { draft: 2.1 } },
    { name: 'HMS Victory', length: 68, beam: 15.8, hydrodynamics: { draft: 5.8 } },
  ];

  // Test representative scenarios including coordinate-based, river-mouth, island, and smoothed-coastline packs
  const scenarioSpecs = [
    { id: 'jamestown', year: 1610 },
    { id: 'tortuga', year: 1645 },
    { id: 'port-royal', year: 1670 },
    { id: 'palos-huelva', year: 1492 },
    { id: 'lisbon', year: 1550 },
    { id: 'plymouth-colony', year: 1625 },
    { id: 'new-amsterdam', year: 1640 },
    { id: 'quebec', year: 1635 },
    { latitude: 24.05, longitude: -74.53, shoreBearing: 280, year: 1492 }, // Guanahaní 1492
    { latitude: 43.68, longitude: -70.20, shoreBearing: 305, year: 1615 }, // Wabanaki Maine
    { latitude: 42.3601, longitude: -71.0589, shoreBearing: 275, year: 1650 }, // Sovereign Shawmut
    { latitude: 19.95, longitude: -75.85, shoreBearing: 5, year: 1510 }, // Sovereign Taíno
  ];

  for (const spec of scenarioSpecs) {
    const pack = generateProceduralCoastalPack({
      ...spec,
      size: 65,
      biomeSize: 32,
      albedoSize: 32,
      vegetationCandidates: 300,
    });
    const halfSpan = pack.region.span * 0.46;

    for (const stage of ['coast', 'harbor', 'dock']) {
      const view = pack.views[stage];
      assert.ok(
        Math.abs(view.x - pack.region.x) <= halfSpan && Math.abs(view.z - pack.region.z) <= halfSpan,
        `${pack.region.id} (${stage}) view (${view.x.toFixed(0)}, ${view.z.toFixed(0)}) stays inside resident grid (±${halfSpan.toFixed(0)}m)`
      );
      const hView = terrainSample(pack.heights, view.x, view.z, pack.region);
      assert.ok(
        hView <= -3.0,
        `${pack.region.id} (${stage}) view must be in navigable water <= -3.0m, got ${hView.toFixed(2)}m`
      );

      for (const vessel of vesselsToTest) {
        const start = safeLandfallStart(pack.heights, view, vessel, pack.region);
        const hStart = terrainSample(pack.heights, start.x, start.z, pack.region);
        assert.ok(
          hStart <= -3.0,
          `${pack.region.id} (${stage}, ${vessel.name}) safeLandfallStart must be in water <= -3.0m, got ${hStart.toFixed(2)}m`
        );
        const boat = {
          ...vessel,
          x: start.x,
          z: start.z,
          heading: view.heading ?? pack.region.shoreBearing ?? 0,
          surgeVelocity: 2.0,
          leewayVelocity: 0,
        };
        const groundedAtSpawn = constrainIslandMotion(pack.heights, boat, start.x, start.z, null, pack.region);
        assert.equal(
          groundedAtSpawn,
          false,
          `${pack.region.id} (${stage}, ${vessel.name}) must not be aground at spawn`
        );
        assert.equal(boat.aground, false);
      }
    }
  }
});

test('coastal provinces keep Jamestown\'s shore to marsh and bank, a work\'s garrison walks smoothly, and ship shaders keep parity', async () => {
  const { createFortGarrison, stepFortGarrison } = await import('../js/crew.js');
  const { CARAVEL } = await import('../js/wgsl/caravel.js');

  const jamestown = generateProceduralCoastalPack({
    id: 'jamestown',
    year: 1609,
    size: 129,
    biomeSize: 64,
    albedoSize: 64,
    vegetationCandidates: 900,
  });

  // 1. Geographic coastal province & DEM wave-exposure beach synthesis
  assert.equal(resolveGeographicCoastalProvince({ id: 'palos-huelva', latitude: 37.23, longitude: -6.89 }).province, 'barrier-strandplain');
  assert.equal(resolveGeographicCoastalProvince({ id: 'guanahani', latitude: 24.05, longitude: -74.53 }).province, 'carbonate-strand');
  assert.equal(resolveGeographicCoastalProvince({ id: 'jamestown', latitude: 37.21, longitude: -76.78 }).province, 'estuarine-riverine');
  assert.equal(resolveGeographicCoastalProvince({ id: 'wabanaki-penobscot', latitude: 44.39, longitude: -68.80 }).province, 'glaciated-rocky');
  assert.equal(resolveGeographicCoastalProvince({ id: 'saba', latitude: 17.63, longitude: -63.24 }).province, 'volcanic-steep');

  let gentleShoreCells = 0;
  let nonSandyShoreCells = 0;
  const m = jamestown.region.biomeSize;
  for (let j = 0; j < m; j++) {
    const v = (j + 0.5) / m;
    const z = jamestown.region.z + (v - 0.5) * jamestown.region.span;
    for (let i = 0; i < m; i++) {
      const u = (i + 0.5) / m;
      const x = jamestown.region.x + (u - 0.5) * jamestown.region.span;
      const h = terrainSample(jamestown.heights, x, z, jamestown.region);
      if (h >= 0.5 && h <= 3.5) {
        gentleShoreCells++;
        if (jamestown.beaches.drySandMask[j * m + i] === 0) nonSandyShoreCells++;
      }
    }
  }
  assert.ok(
    gentleShoreCells > 10 && nonSandyShoreCells / gentleShoreCells > 0.55,
    'Estuarine/riverine Jamestown shoreline is predominantly vegetated bank/marsh rather than continuous beach'
  );

  // 2. The garrison of the works its board stands walks smoothly with aligned world yaw. Havana's board of 1600 stands
  // armed works; this registers it for the rest of the file.
  const garrison = createFortGarrison(boardPack('havana:1600').port);
  assert.ok(garrison.soldiers.length > 0, 'Havana\'s works are manned');
  // Step garrison forward until patrol wait expires and verify smooth turning and walk distance progression
  for (const s of garrison.soldiers) s.wait = 0;
  stepFortGarrison(garrison, 0.05);
  assert.ok(garrison.soldiers.some((s) => s.walk > 0 && s.walkDistance > 0), 'Garrison soldiers advance walk cycle smoothly');

  // 3. Ship WGSL shader parity for Pinta, Santa Maria, and procedural fleet
  assert.ok(CARAVEL.includes('let isProceduralFleet=hull.rig.w<.5 && abs(hull.size.y-20.0)>.2;'));
  assert.ok(CARAVEL.includes('fn vesselPainted(material:u32)->bool {return material==20u || material==21u || material==23u || material==24u || material==26u;}'));
});

test('Crow’s nest, masthead pennant, stern outlicker, yard parrels, and rear mizzen sail connect cleanly to masts and hulls across all ships', async () => {
  const { crowsNestDesignStation, sternEnsignDesignStation } = await import('../js/boat.js');
  const { vesselRigAtRest } = await import('../js/vessel-detail.js');
  const { RIG_MASTS, mastPoint } = await import('../js/rigging.js');
  const { VICTORY_MASTS, victoryMastPoint } = await import('../js/models/victory.js');
  const { proceduralRigContext } = await import('../js/additional-rig.js');

  // 1. Niña crow's nest and masthead pennant align with the raked mainmast shaft (not floating at z = -0.76)
  const ninaNest = crowsNestDesignStation({ modelId: 'nina' });
  const ninaMastAtNest = mastPoint(0, ninaNest.y);
  const ninaMastHead = mastPoint(0, RIG_MASTS[0].height);
  assert.ok(Math.abs(ninaNest.z - ninaMastAtNest[2]) < 1e-4, `Niña crow's nest z (${ninaNest.z}) aligns with raked mainmast (${ninaMastAtNest[2]})`);
  assert.ok(Math.abs((ninaNest.y + ninaNest.pennantLift) - ninaMastHead[1]) < 1e-4, 'Niña pennant hoist top matches mainmast head Y');
  assert.ok(Math.abs(ninaNest.headZ - ninaMastHead[2]) < 1e-4, 'Niña pennant hoist Z matches mainmast head Z');

  // 2. Victory crow's nest and pennant align with the raked mainmast shaft
  const vicNest = crowsNestDesignStation({ modelId: 'victory' });
  const vicMastAtNest = victoryMastPoint(1, vicNest.y);
  const vicMastHead = victoryMastPoint(1, VICTORY_MASTS[1].height);
  assert.ok(Math.abs(vicNest.z - vicMastAtNest[2]) < 1e-4, 'Victory lookout station Z aligns with raked mainmast');
  assert.ok(Math.abs((vicNest.y + vicNest.pennantLift) - vicMastHead[1]) < 1e-4, 'Victory pennant hoist top matches mainmast head Y');
  assert.ok(Math.abs(vicNest.headZ - vicMastHead[2]) < 1e-4, 'Victory pennant hoist Z matches mainmast head Z');

  // 3. Pinta, Santa María, Flying Cloud, Gipsy Moth IV, Oseberg, and Lusoria align with their primary raked mast
  for (const modelId of ['pinta', 'santa-maria', 'flying-cloud', 'gipsy-moth-iv', 'oseberg', 'lusoria']) {
    const cn = crowsNestDesignStation({ modelId });
    const rigCtx = proceduralRigContext(modelId);
    const mast = rigCtx.masts.reduce((best, m) => (!best || m.height > best.height ? m : best), null);
    const expectedPos = rigCtx.mastPoint
      ? rigCtx.mastPoint(mast.index ?? 0, cn.y)
      : [0, cn.y, mast.foot[2] + (mast.head[2] - mast.foot[2]) * ((cn.y - mast.foot[1]) / (mast.head[1] - mast.foot[1]))];
    assert.ok(Math.abs(cn.z - expectedPos[2]) < 1e-4, `${modelId} station z (${cn.z}) matches raked mast (${expectedPos[2]})`);
    assert.ok(Math.abs(cn.headZ - mast.head[2]) < 1e-4, `${modelId} headZ (${cn.headZ}) matches masthead z (${mast.head[2]})`);
  }

  // 4. Taíno canoe (no masts) suppresses basket, pennant, and stern flagstaff
  const canoeNest = crowsNestDesignStation({ modelId: 'taino-canoe' });
  const canoeStern = sternEnsignDesignStation({ modelId: 'taino-canoe' });
  assert.equal(canoeNest.showBasket, 0);
  assert.equal(canoeNest.showPennant, 0);
  assert.equal(canoeStern.showEnsign, 0);

  // 5. Niña, Pinta, and Santa María generate parrel/truss collars (modes 6 & 7) and stern outlicker + mizzen sheet connecting the rear sail to the hull transom
  for (const [modelId, hullEndZ] of [['nina', 5.60], ['pinta', 6.0], ['santa-maria', 6.0]]) {
    const stern = sternEnsignDesignStation({ modelId });
    assert.ok(stern.z - stern.outlickerSpan <= hullEndZ - 0.15, `${modelId} stern outlicker bracket extends forward into hull transom (${hullEndZ})`);
    // Her rig's connectors at rest (js/vessel-detail.js): oak and iron spars (material 1, 3), hemp (12).
    const { anchors, tubes } = vesselRigAtRest(modelId);
    assert.ok(tubes.length >= 60, `${modelId} generates rig connectors (${tubes.length} tubes)`);
    let hasInboardSpar = false;
    let hasAftOutlickerTip = false;
    let hasAftMizzenSheet = false;
    for (const tube of tubes) {
      const spar = tube.shape[2] !== 12;
      for (const end of [tube.a, tube.b]) {
        const z = anchors[end[3]].p[2] + end[2];
        if (spar && z <= hullEndZ - 0.15 && z >= hullEndZ - 0.6) hasInboardSpar = true;
        if (spar && z >= stern.aftSailZ + 0.10) hasAftOutlickerTip = true;
        if (!spar && z >= stern.aftSailZ - 0.05) hasAftMizzenSheet = true;
      }
    }
    assert.ok(hasInboardSpar, `${modelId} stern outlicker spar roots inside the hull transom (z <= ${hullEndZ})`);
    assert.ok(hasAftOutlickerTip, `${modelId} stern outlicker spar reaches abaft the overhanging rear sail clew (${stern.aftSailZ})`);
    assert.ok(hasAftMizzenSheet, `${modelId} mizzen outlicker sheet connects the overhanging rear sail clew to the stern outlicker & hull`);
  }
});

test('Blender-audited architectural models feature per-vertex 3D AO gradients, smooth curved normals, PBR reflections, and multi-tier LOD', async () => {
  const { TERRAIN_LAND, TERRAIN_CITY } = await import('../js/wgsl/terrain.js');
  // 1. Verify WGSL shaders include directional sky-hemisphere + bounce GI, mipmapped envCube reflections, GGX specular, leaded glass, and slope-aligned tejas
  assert.ok(TERRAIN_LAND.includes('reflect(-v,n)') && TERRAIN_CITY.includes('reflect(-v,n)'), 'landFinish computes environment reflection vector');
  assert.ok(TERRAIN_LAND.includes('let specBRDF=(D*G*fresnelSun)') && TERRAIN_CITY.includes('let specBRDF=(D*G*fresnelSun)'), 'landFinish computes physical GGX microfacet specular BRDF');
  assert.ok(TERRAIN_LAND.includes('let archShadow=smoothstep(') && TERRAIN_CITY.includes('let archShadow=smoothstep('), 'landFinish applies architectural cavity & eave self-shadowing');
  assert.ok(!/mix\(world\.(xz|zy),/.test(TERRAIN_LAND) && !/mix\(world\.(xz|zy),/.test(TERRAIN_CITY), 'material coordinates pick one world plane, since blending planes thousands of metres apart stripes slopes');
  assert.ok(TERRAIN_LAND.includes('let screeWeight='), 'bare slopes rest as loose stone at every viewing range');
  assert.ok(TERRAIN_CITY.includes('let isGlazedWindow=in.kind.y>0.25'), 'landOpaque renders reflective diamond-leaded casement glass on kind 14 windows');
  assert.ok(TERRAIN_CITY.includes('let tileTan=select('), 'landOpaque aligns terracotta barrel tile flutes along roof slope tangent');
  assert.ok(TERRAIN_CITY.includes('let archLodFade='), 'landOpaque applies multi-tier distance LOD fade on architectural materials');
  const landBranchBlock = TERRAIN_LAND.slice(TERRAIN_LAND.indexOf('var canopyBackscatter=0.0;'), TERRAIN_LAND.indexOf('let reliefX=dpdx(relief);'));
  const cityBranchBlock = TERRAIN_CITY.slice(TERRAIN_CITY.indexOf('var surfaceWet=0.0;'), TERRAIN_CITY.indexOf('let reliefX=dpdx(relief);'));
  assert.ok(!/dpdx|dpdy|fwidth/.test(landBranchBlock), 'No WGSL screen-space derivative calls inside non-uniform land branches');
  assert.ok(!/dpdx|dpdy|fwidth/.test(cityBranchBlock), 'No WGSL screen-space derivative calls inside non-uniform city branches');

  // 2. Verify the city's types emit continuous per-vertex AO gradients, and smooth curved normals on a round tower
  for (const key of ['GUN_TOWER_ROUND', 'CHURCH_GREAT', 'CUSTOMHOUSE', 'HOUSE_EAVES']) {
    const geom = buildType(CITY_TYPE[key]);
    const v = geom.vertices;
    const idx = geom.indices;
    let aoGradTris = 0;
    let smoothNormTris = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 8, i1 = idx[t + 1] * 8, i2 = idx[t + 2] * 8;
      const s0 = v[i0 + 7], s1 = v[i1 + 7], s2 = v[i2 + 7];
      if (Math.max(s0, s1, s2) - Math.min(s0, s1, s2) > 0.005) aoGradTris++;
      const dot01 = v[i0 + 3] * v[i1 + 3] + v[i0 + 4] * v[i1 + 4] + v[i0 + 5] * v[i1 + 5];
      const dot12 = v[i1 + 3] * v[i2 + 3] + v[i1 + 4] * v[i2 + 4] + v[i1 + 5] * v[i2 + 5];
      if (Math.min(dot01, dot12) < 0.998) smoothNormTris++;
    }
    const totalTris = idx.length / 3;
    assert.ok(aoGradTris > totalTris * 0.75, `${key} has per-vertex AO/shadow gradients on >75% of triangles (${aoGradTris}/${totalTris})`);
    if (key === 'GUN_TOWER_ROUND') {
      assert.ok(smoothNormTris > 20, `${key} has smooth radial vertex normals on its round shaft (${smoothNormTris} smooth tris)`);
    }
  }

  // 3. Verify a work's iron gun emits lathe-turned cast-iron barrel and trunnions (kind 18) with smooth radial normals
  assert.ok(TERRAIN_CITY.includes('let bareIron=clamp('), 'landOpaque shades kind 18 as dark sand-cast ordnance iron');
  assert.ok(TERRAIN_CITY.includes('let isMetal=wet<-0.01;'), 'landFinish applies conductor Fresnel reflectance for cast-iron ordnance');
  {
    const geom = buildType(cityGunType(1650));
    const v = geom.vertices;
    const idx = geom.indices;
    let castIronTris = 0;
    let smoothCastIronTris = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 8, i1 = idx[t + 1] * 8, i2 = idx[t + 2] * 8;
      if (Math.floor(v[i0 + 6]) === 18) {
        castIronTris++;
        const dot01 = v[i0 + 3] * v[i1 + 3] + v[i0 + 4] * v[i1 + 4] + v[i0 + 5] * v[i1 + 5];
        const dot12 = v[i1 + 3] * v[i2 + 3] + v[i1 + 4] * v[i2 + 4] + v[i1 + 5] * v[i2 + 5];
        if (Math.min(dot01, dot12) < 0.995) smoothCastIronTris++;
      }
    }
    assert.ok(castIronTris >= 50, `the iron gun emits its lathe-turned barrel and trunnions (${castIronTris} tris)`);
    assert.ok(smoothCastIronTris >= 30, `its barrel uses smooth radial lathe normals (${smoothCastIronTris} smooth tris)`);
  }
});

test('Portugal 5-tier multi-cohort forest pack loads 12 veteran+canopy prototypes and plants Lisboa\'s groves, tree lines and woods, with none in the city', async () => {
  const fetchLocalAsset = async (url) => {
    const buf = fs.readFileSync(url);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => ab,
      json: async () => JSON.parse(buf.toString('utf8')),
      blob: async () => new Blob([ab]),
    };
  };
  const portugalPack = await loadForestScenery({
    assets: PORTUGAL_FOREST_ASSETS,
    fetchAsset: fetchLocalAsset,
    decodeImage: async () => ({ width: 512, height: 512, close() {} }),
  });
  assert.equal(portugalPack.manifest.prototypes.length, 12);
  assert.deepEqual(
    portugalPack.manifest.prototypes.map((p) => `${p.species}:${p.cohort}`),
    [
      'oak:veteran',
      'chestnut:veteran',
      'maple:veteran',
      'elm:veteran',
      'birch:veteran',
      'blueberry:veteran',
      'oak:canopy',
      'chestnut:canopy',
      'maple:canopy',
      'elm:canopy',
      'birch:canopy',
      'blueberry:canopy',
    ]
  );
  assert.equal(portugalPack.nativeLod, undefined, 'a pack carries no tier ladder: its trees draw through the one continuum');

  const { retargetForestPackToProcedural } = await import('../js/terrain.js');
  registerBakedBoard(readBoard('lisbon:1550'));
  const lisbonPack = generateProceduralCoastalPack('lisbon');
  const groundFn = (x, z) => terrainSample(lisbonPack.heights, x, z, lisbonPack.region);
  const retargeted = retargetForestPackToProcedural(portugalPack, lisbonPack, groundFn);

  assert.ok(retargeted.manifest.rootCount >= 22000, `Expected Lisboa to place >=22,000 trees across the 5-tier Portugal woodland pack, got ${retargeted.manifest.rootCount}`);
  // Lisbon stands in farmed country. Its olive groves and garden and orchard trees are the croft continuum's
  // (js/croft-layout.js); this pack plants the tree lines along hedges and roads, the wood edges, the town's trees
  // and the woods the country keeps. The city itself is houses, not forest.
  const country = oldWorldCountry(lisbonPack.region, lisbonPack.heights, lisbonPack.port);
  assert.ok(country?.town, 'Lisboa is an Old World city');
  const loneTrees = new Set();
  for (let k = 0; k + 3 < (country.loneTrees?.length ?? 0); k += 4) {
    loneTrees.add(`${country.loneTrees[k].toFixed(2)},${country.loneTrees[k + 1].toFixed(2)}`);
  }
  let inTown = 0, misplaced = 0, inWood = 0, tended = 0, forbidden = 0;
  const lisbonRoots = forestPackRoots(retargeted);
  for (let i = 0; i < retargeted.manifest.rootCount; i++) {
    const x = lisbonRoots[i * 12], z = lisbonRoots[i * 12 + 2];
    if (country.beyondTown(x, z) <= 0) {
      inTown++;
      const ground = country.plan.groundAt(x, z);
      if (country.plan.treesAt(x, z) === CITY_TREES.NONE || ground === CITY_GROUND.HOUSE || ground === CITY_GROUND.STREET) misplaced++;
    }
    const trees = country.treesAt(x, z);
    if (trees === null) inWood++;
    else if (trees === OLD_WORLD_NO_TREES) { if (!loneTrees.has(`${x.toFixed(2)},${z.toFixed(2)}`)) forbidden++; }
    else tended++;
  }
  // In the city a tree stands only where the town plants one: round a square, in a walled garden, in a yard.
  assert.equal(misplaced, 0, 'no tree in a house or a street');
  assert.ok(inTown > 100 && inTown < 5000, `the town's own trees: ${inTown}`);
  assert.equal(forbidden, 0, 'no tree on a road, a cornfield or open pasture');
  assert.ok(tended >= 1500, `hedgerows, roadsides and wood edges carry the pack's tended trees: ${tended}`);
  const { croftOrchardGridPoints } = await import('../js/croft-layout.js');
  const groves = croftOrchardGridPoints(country.board, { region: lisbonPack.region, heightAt: groundFn });
  assert.ok(groves.length >= 10000, `the groves and orchards still stand, from the croft continuum: ${groves.length}`);
  assert.ok(inWood >= 6000, `the woods are still woods: ${inWood}`);
  const veteranRoots = retargeted.manifest.prototypes
    .filter((p) => p.cohort === 'veteran' && p.species !== 'blueberry')
    .reduce((acc, p) => acc + p.rootCount, 0);
  assert.ok(veteranRoots >= tended, `a farmer's tree is a grown tree, not a sapling: ${veteranRoots} of ${tended}`);
});

// A port call is "Moor and go ashore" only where the ship that starts at the dock can get a line to a pier. Both
// halves have failed apart: a berth too shoal is moved off by safeLandfallStart, and then the pier is out of reach.
// The moles and quays are the port's waterfront, as its board laid it (js/board-waterfront.js).
const DOCK_CARAVEL = { length: 20, beam: 6, hydrodynamics: { draft: 2.1 } };
function dockBerthFault(label, port, views, heights, region) {
  if (!port.waterfront.some((w) => w.kind === 'pier' || w.kind === 'quay')) return null;
  const dock = views.dock;
  if (dock.moved) return `${label}: the dock start was moved off its berth (${port.dockBerth.x.toFixed(0)}, ${port.dockBerth.z.toFixed(0)})`;
  if (dock.depth < 3.1) return `${label}: ${dock.depth.toFixed(1)} m of water at the berth`;
  const again = safeLandfallStart(heights, { x: dock.x, z: dock.z, heading: dock.heading }, DOCK_CARAVEL, region);
  if (again.moved) return `${label}: the caravel does not float at her berth`;
  const pier = findNearestPier({ x: dock.x, z: dock.z, heading: dock.heading, beam: 6 }, { portWaterfront: port.waterfront });
  if (!pier) return `${label}: no pier within ${MOORING_LINE_REACH_M} m of the berth`;
  return null;
}

test('every port founded on its board berths the caravel afloat within a line of its waterfront, and lets its rivers out', () => {
  const familyOfKind = { quay: 'QUAY', 'quay-turn': 'QUAY_TURN', pier: 'PIER', slipway: 'SLIPWAY', careening: 'CAREENING_SHED', canoe: 'CANOE_LANDING' };
  const faults = [], dams = [], crossed = [];
  let berthed = 0, arched = 0, turns = 0, lisbon = null;
  for (const key of Object.keys(BAKED_BOARDS)) {
    const pack = boardPack(key);
    // Each waterfront record is drawn as the type of its kind: a quay over a river's mouth on its arches.
    for (const w of pack.port.waterfront) assert.equal(cityFamilyOf(w.type).key, w.arches ? 'QUAY_ARCH' : familyOfKind[w.kind], `${key}: a ${w.kind} is drawn as its type`);
    // The sections of a quay meet square or about a wedge where the shore turns: no two overlap.
    const sections = pack.port.waterfront.filter((w) => w.kind === 'quay').map((w) => footprint(w.x, w.z, w.width, w.length, w.yaw));
    turns += pack.port.waterfront.filter((w) => w.kind === 'quay-turn').length;
    for (let i = 0; i < sections.length; i++) for (let j = i + 1; j < sections.length; j++) {
      if (cityFootprintsOverlap(sections[i], sections[j], -0.05)) crossed.push(`${key}: quay sections at ${sections[i].x.toFixed(0)}, ${sections[i].z.toFixed(0)} and ${sections[j].x.toFixed(0)}, ${sections[j].z.toFixed(0)} overlap`);
    }
    // Nothing laid on the shore stands solid across a river's channel: a quay there is carried on arches, and the
    // beach's works stand clear of it (a mole's bents let it through).
    const rivers = widenBoardRivers(readBoard(key).board.rivers ?? []), { x: ox, z: oz } = pack.region;
    for (const w of pack.port.waterfront) {
      if (w.kind === 'pier') continue;
      const f = footprint(w.x, w.z, w.width, w.length, w.yaw);
      const over = rivers.some(({ points: p }) => {
        for (let k = 0; k + 5 < p.length; k += 3) if (segRectDist(f, ox + p[k], oz + p[k + 1], ox + p[k + 3], oz + p[k + 4]) < (p[k + 2] + p[k + 5]) / 2) return true;
        return false;
      });
      if (over && !w.arches) dams.push(`${key}: a ${w.kind} at ${w.x.toFixed(0)}, ${w.z.toFixed(0)} dams a river`);
      if (w.arches) arched++;
    }
    const fault = dockBerthFault(key, pack.port, pack.views, pack.heights, pack.region);
    if (fault) faults.push(fault);
    if (pack.port.waterfront.some((w) => w.kind === 'pier' || w.kind === 'quay')) berthed++;
    if (key === 'lisbon:1550') lisbon = pack;
  }
  assert.deepEqual(faults, []);
  assert.deepEqual(dams, []);
  assert.deepEqual(crossed, []);
  assert.ok(turns > 0, 'some quay turns with its shore about a wedge');
  assert.ok(arched > 0, 'some quay is carried over a river on arches');
  assert.ok(berthed > 0, 'some board lays a quay or a mole to berth at');
  // Lisbon's seat lays its quay along the river.
  assert.ok(lisbon.port.waterfront.some((w) => w.seat && w.kind === 'quay'), 'Lisbon lays its quay');
});

// An earthen town's palisade is stood a section at a time round its circuit; each section meets the next end to end
// (at a bend, a little past it), open only at its gates, its ways and its water.
test('a native town\'s palisade stands closed round its circuit but for its gates, ways and water', () => {
  const pack = boardPack('quebec:1550'), { typed, typedTypes } = pack.city, family = cityFamilyOf(CITY_TYPE.PALISADE), ends = [];
  for (let i = 0; i < typedTypes.length; i++) {
    const t = typedTypes[i];
    if (t < family.from || t >= family.from + family.count) continue;
    const o = i * CITY_TYPED_FLOATS, half = CITY_BUILDING_TYPES[t].length / 2, ux = Math.sin(typed[o + 3]), uz = Math.cos(typed[o + 3]);
    ends.push([typed[o] - ux * half, typed[o + 2] - uz * half, i], [typed[o] + ux * half, typed[o + 2] + uz * half, i]);
  }
  assert.ok(ends.length > 200, `Stadacona is ringed by its palisade (${ends.length / 2} sections)`);
  const met = ends.filter(([x, z, i]) => ends.some(([x2, z2, j]) => j !== i && Math.hypot(x - x2, z - z2) < 1.5)).length;
  assert.ok(met / ends.length > 0.9, `${met} of ${ends.length} ends of its sections meet another`);
});

test('the same holds on the real coasts kept for the forts, each on its board of 1550', () => {
  const folder = new URL('./data/harbours/', import.meta.url), faults = [];
  let laid = 0;
  for (const file of fs.readdirSync(folder)) {
    const id = file.replace('.bin.gz', ''), key = `${id}:1550`;
    if (!BAKED_BOARDS[key]) continue;
    registerBakedBoard(readBoard(key));
    const all = zlib.gunzipSync(fs.readFileSync(new URL(file, folder))), length = all.readUInt32LE(0), header = JSON.parse(all.subarray(4, 4 + length).toString());
    const words = new Int16Array(all.buffer.slice(all.byteOffset + 4 + length, all.byteOffset + all.length));
    const region = resolveGlobalCoastalRegion({ id, year: 1550, size: header.size, biomeSize: 64, albedoSize: 64, vegetationCandidates: 100, latitude: header.latitude, longitude: header.longitude, shoreBearing: header.shoreBearing });
    const heights = new Float32Array(words.length);
    for (let i = 0; i < words.length; i++) heights[i] = words[i] / 10;
    // As finalizeProceduralCoastalPack does it.
    smoothCoastlineAndForeshoreBeaches(heights, region, {});
    const port = placeCoastalPort(region, heights, { coastIsReal: true });
    smoothCoastlineAndForeshoreBeaches(heights, region, { preservePortCore: port });
    // As dressProceduralCoastalPack does it: the board's country, then the port on its waterfront.
    const country = oldWorldCountry(region, heights, port);
    port.works = country?.works ?? [];
    settlePortOnWaterfront(port, heights, region, country?.waterfront ?? []);
    if (port.waterfront.length) laid++;
    const fault = dockBerthFault(key, port, createCoastalViews(region, heights, port), heights, region);
    if (fault) faults.push(fault);
  }
  assert.deepEqual(faults, []);
  assert.ok(laid > 0, 'some harbour lays its waterfront');
});

// A straight shore with a pier, on the desktop grid's 16 m cells. `shape` raises or lowers the sea floor.
function pierOnAShore(shape) {
  const region = resolveGlobalCoastalRegion({ latitude: 20, longitude: -40, shoreBearing: 0, span: 2048, size: 129, biomeSize: 64, albedoSize: 64, vegetationCandidates: 10 });
  const n = region.size, heights = new Float32Array(n * n);
  // Bearing 0 looks north, so the land is to the north (z falling) and the sea to the south.
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = region.x + (i / (n - 1) - 0.5) * region.span, z = region.z + (j / (n - 1) - 0.5) * region.span, off = z - region.z;
    heights[j * n + i] = shape(x - region.x, off, off <= 0 ? 2 : -Math.min(12, 1 + off * 0.2));
  }
  // The pier runs 68 m out from the shore; yaw 0 lays its length along z.
  const pier = { kind: 'pier', x: region.x, y: 0, z: region.z + 30, yaw: 0, width: 7.5, length: 68, deck: 2.15 };
  return { region, heights, pier, wanted: { x: region.x - 6, z: region.z + 90 } };
}
const dockStart = (heights, region, at) => safeLandfallStart(heights, { x: at.x, z: at.z, heading: 270 }, DOCK_CARAVEL, region);

test('a dock berth keeps its place in clear water, and leaves a spit or a shoal for water by the pier', () => {
  const open = pierOnAShore((x, off, h) => h);
  const kept = settleDockBerth(open.heights, open.region, [open.pier], open.wanted);
  assert.deepEqual(kept, open.wanted, 'deep water in reach of the pier: the berth stays where the port was drawn');

  // Havana's fault: a tongue of land beside the pier head, under the hull's swinging room but not under her keel.
  const spit = pierOnAShore((x, off, h) => (off > 0 && x < -14 && x > -70 && off < 110 ? 1.4 : h));
  assert.ok(terrainSample(spit.heights, spit.wanted.x, spit.wanted.z, spit.region) < -3.1, 'the keel itself has water');
  assert.equal(dockStart(spit.heights, spit.region, spit.wanted).moved, true, 'and yet she cannot lie there');
  const before = new Float32Array(spit.heights);
  const moved = settleDockBerth(spit.heights, spit.region, [spit.pier], spit.wanted);
  assert.notDeepEqual(moved, spit.wanted);
  assert.equal(dockStart(spit.heights, spit.region, moved).moved, false, 'she floats where the berth went');
  assert.ok(findNearestPier({ ...moved, heading: 270, beam: 6 }, { portWaterfront: [spit.pier] }), 'with a line to the pier');
  assert.deepEqual(spit.heights, before, 'and no ground was moved to do it');

  // A pier in the shallows: nowhere in reach floats her, so the mud is dredged and the land is left alone.
  const shoal = pierOnAShore((x, off, h) => (off > 0 ? -1.5 : h));
  const untouched = new Float32Array(shoal.heights);
  const dredged = settleDockBerth(shoal.heights, shoal.region, [shoal.pier], shoal.wanted);
  assert.equal(dockStart(shoal.heights, shoal.region, dredged).moved, false, 'she floats in the dredged berth');
  assert.ok(findNearestPier({ ...dredged, heading: 270, beam: 6 }, { portWaterfront: [shoal.pier] }));
  let deepened = 0;
  for (let k = 0; k < untouched.length; k++) {
    if (untouched[k] > 0.25) assert.equal(shoal.heights[k], untouched[k], 'land is never dredged');
    else if (shoal.heights[k] < untouched[k]) deepened++;
    else assert.equal(shoal.heights[k], untouched[k]);
  }
  assert.ok(deepened > 20 && deepened < 400, `a berth was dredged, not a harbour (${deepened} cells)`);

  // No pier, no line: the place is left as it was.
  assert.deepEqual(settleDockBerth(spit.heights, spit.region, [], spit.wanted), spit.wanted);
});

// Terrarium elevation tiles, as upgradeProceduralPackWithRealDEM decodes them: a low plain between the sea and a steep hill.
function plainAndHillTile() {
  const tile = new Uint8ClampedArray(256 * 256 * 4);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const band = (x + y) % 128;
    const h = band < 56 ? 0 : band < 76 ? 1.8 : 1.8 + (band - 76) * 8;
    const value = Math.round((h + 32768) * 256), at = (y * 256 + x) * 4;
    tile[at] = (value >> 16) & 255; tile[at + 1] = (value >> 8) & 255; tile[at + 2] = value & 255; tile[at + 3] = 255;
  }
  return tile;
}

test('real elevation keeps its low coast and its own relief unless the region is a steep island', async () => {
  // The cleanup itself: a cone in deep water with a skirt of false land round it and a needle offshore.
  const n = 96, dem = new Float32Array(n * n).fill(-40);
  let land = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const r = Math.hypot(i - 48, j - 48);
    if (r < 20) dem[j * n + i] = 6 + (20 - r) * 30;
    else if (r < 26) dem[j * n + i] = 1.5;
    if (dem[j * n + i] > 0.25) land++;
  }
  dem[10 * n + 10] = 30; dem[10 * n + 11] = 30; land += 2;
  const drowned = drownDemCoastalRinging(dem, n, 606, land);
  assert.ok(drowned > 400, `the skirt and the needle go back to the sea (${drowned} cells)`);
  assert.equal(dem[10 * n + 10], -1.5);
  assert.equal(dem[48 * n + 48 + 24], -1.5, 'the skirt');
  assert.ok(dem[48 * n + 48 + 19] > 5.2 && dem[48 * n + 48] > 500, 'the island stands');

  // The same test drowns a real coastal plain, so relief alone no longer asks for it.
  const tile = plainAndHillTile(), grid = { size: 129, biomeSize: 64, albedoSize: 64, vegetationCandidates: 100, deferSynthesis: true };
  const built = async (extra) => {
    const pack = generateProceduralCoastalPack({ latitude: 20, longitude: -40, shoreBearing: 135, ...extra }, grid);
    await upgradeProceduralPackWithRealDEM(pack, { fetchTile: async () => tile });
    assert.match(pack.elevationSource, /terrarium/);
    const size = pack.region.size, inset = Math.ceil(size * 0.2);
    let plain = 0, reshaped = 0, top = -Infinity;
    for (let j = inset; j < size - inset; j++) for (let i = inset; i < size - inset; i++) {
      const k = j * size + i;
      if (pack.rawDem[k] > 0.25 && pack.rawDem[k] < 2.5) plain++;
      if (pack.rawDem[k] > 0.25 && Math.abs(pack.rawHeights[k] - pack.rawDem[k]) > 0.5) reshaped++;
      top = Math.max(top, pack.rawDem[k]);
    }
    return { pack, plain, reshaped, top };
  };
  const mainland = await built({});
  assert.equal(mainland.pack.region.steepIslandDem, false);
  assert.ok(mainland.top > 240, `relief that used to ask for the cleanup and the scarps (${mainland.top.toFixed(0)} m)`);
  assert.ok(mainland.plain > 400, `the plain is land (${mainland.plain} cells)`);
  assert.equal(mainland.reshaped, 0, 'and the ground is the elevation data, with no made-up cliffs');
  const island = await built({ steepIslandDem: true });
  assert.equal(island.pack.region.steepIslandDem, true);
  assert.ok(island.plain < mainland.plain * 0.5, `asked for, the cleanup takes the low ground (${island.plain} of ${mainland.plain} cells left)`);
  assert.ok(island.reshaped > 50, `and the scarps are cut (${island.reshaped} cells)`);
  // Saba is the island it was written for, by name or by place.
  assert.equal(resolveGlobalCoastalRegion('saba').steepIslandDem, true);
  assert.equal(resolveGlobalCoastalRegion({ latitude: 17.63, longitude: -63.24 }).steepIslandDem, true);
  for (const id of ['havana', 'lisbon', 'acapulco', 'rio-de-janeiro', 'st-kitts', 'tenerife']) assert.ok(!resolveGlobalCoastalRegion(id).steepIslandDem, id);
});

test('damage shading reads a building kind as a whole number, whatever turn or window coordinate its fraction carries', async () => {
  const { TERRAIN_CITY } = await import('../js/wgsl/terrain.js');
  // The shader's own tests, run here on every value the mesh writes. Their syntax is JavaScript's but for abs.
  const names = ['isAperture', 'isThatch', 'isCastIron', 'isStoneRubble'].filter((name) => TERRAIN_CITY.includes(`let ${name}=`));
  const source = names.map((name) => `const ${name}=${TERRAIN_CITY.match(new RegExp(`let ${name}=([^;]+);`))[1]};`).join('').replace(/in\.kind\.x/g, 'k').replace(/\babs\(/g, 'Math.abs(');
  const shadedAs = new Function('k', `${source}return isAperture?'opening':isCastIron?'iron':isStoneRubble?'stone':'timber';`);
  const wanted = { 10: 'timber', 11: 'stone', 12: 'stone', 13: 'stone', 14: 'opening', 15: 'timber', 16: 'stone', 17: 'timber', 18: 'iron' };
  // buildCityTypeGeometry writes kind + 0.02 + (turn / pi) * 0.46, and across a glazed window 14.02 to 14.46.
  for (const [kind, as] of Object.entries(wanted)) for (let step = 0; step <= 46; step++) {
    const k = Number(kind) + 0.02 + step * 0.01;
    assert.equal(shadedAs(k), as, `kind ${k.toFixed(2)}, a building turned ${Math.round((step / 46) * 180)} degrees`);
  }
  // Spalled stone, its grit and splintered timber each have their own noise: one sample reused makes them move as one.
  const offsets = ['spallDetail', 'gritDetail', 'splinterNoise'].map((name) => TERRAIN_CITY.match(new RegExp(`let ${name}=landOrientedDetail\\(world\\+vec3f\\(([^)]+)\\)`))?.[1]);
  assert.ok(offsets.every(Boolean), `each is its own sample: ${offsets}`);
  assert.equal(new Set(offsets).size, 3);
});

test('an opening is one thing on every face: an arched portal is dark all round, and a window glazed all round', () => {
  // The customhouse's builder draws both: its arcade's arches (dark portals) and its facade bays' windows.
  const geometry = buildType(CITY_TYPE.CUSTOMHOUSE);
  const openings = (group) => {
    const shades = [];
    for (let i = group.firstIndex; i < group.firstIndex + group.indexCount; i++) {
      const at = geometry.indices[i] * 8;
      if (Math.floor(geometry.vertices[at + 6] + 0.01) === 14) shades.push(geometry.vertices[at + 7]);
    }
    return shades;
  };
  const portals = geometry.groups.filter((group) => group.partKey === 'arch_vault');
  assert.ok(portals.length >= 2, `${portals.length} arched portals in the customhouse`);
  for (const portal of portals) {
    const shades = openings(portal);
    assert.ok(shades.length >= 20, 'the arch has its opening');
    // The terrain shader glazes whatever of kind 14 is lit above a quarter.
    assert.deepEqual(shades.filter((shade) => shade > 0.25), [], `${portal.id}: no face of the portal is glass`);
  }
  const windows = geometry.groups.filter((group) => /window/.test(group.partKey)).map(openings).filter((shades) => shades.length);
  assert.ok(windows.length >= 4, `${windows.length} window parts`);
  for (const shades of windows) assert.ok(shades.every((shade) => shade > 0.25), 'every face of a window is glazed');
});

test('despikeCoastalDem erases sheer Terrarium void-tower monoliths while preserving real steep volcanic peaks', () => {
  const n = 64;
  const step = 16;
  // 1. Coastal bay with an isolated 780 m corrupted mosaic block and a connected 650 m sheer cliff strip in 0 m sea water
  const bad = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      // Natural gentle shore rising from -2 m on left to +45 m on right
      bad[y * n + x] = x < 30 ? -2.0 : (x - 30) * 1.3;
    }
  }
  // Isolated 8x8 780 m corrupted monolith standing directly in -2 m ocean (reproduces Iceland 65N Terrarium bug)
  for (let y = 12; y < 20; y++) for (let x = 8; x < 16; x++) bad[y * n + x] = 780.0;
  // Single-cell 895 m needle on the shoreline
  bad[40 * n + 31] = 895.0;
  const resBad = despikeCoastalDem(bad, n, n, step);
  assert.ok(resBad.repairedComponents >= 65, `expected corrupted tower & needle erased, got ${resBad.repairedComponents}`);
  let maxTower = -Infinity, maxJump = 0;
  for (let y = 12; y < 20; y++) for (let x = 8; x < 16; x++) maxTower = Math.max(maxTower, bad[y * n + x]);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (x + 1 < n) maxJump = Math.max(maxJump, Math.abs(bad[y * n + x] - bad[y * n + x + 1]));
    if (y + 1 < n) maxJump = Math.max(maxJump, Math.abs(bad[y * n + x] - bad[(y + 1) * n + x]));
  }
  assert.ok(maxTower < 1.0, `erased ocean monolith should return to sea level, got ${maxTower}`);
  assert.ok(maxJump <= 20.0, `max cell-to-cell jump should be physically bounded, got ${maxJump}`);
  assert.ok(Math.abs(bad[32 * n + 55] - (55 - 30) * 1.3) < 0.01, 'healthy inland hill stays untouched');

  // 2. Real steep volcanic cone (Saba-like 870 m peak rising cleanly at 25 m / 16 m cell): 100% untouched!
  const volcano = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const r = Math.hypot(x - 32, y - 32);
      volcano[y * n + x] = Math.max(-5, 870 - r * 26);
    }
  }
  const beforePeak = volcano[32 * n + 32];
  const resVolc = despikeCoastalDem(volcano, n, n, step);
  assert.equal(resVolc.repairedComponents, 0, 'real volcano has zero corrupted components');
  assert.equal(resVolc.slopeRelaxed, 0, 'real 58-degree volcano needs zero slope relaxation');
  assert.equal(volcano[32 * n + 32], beforePeak, 'volcano peak preserved exactly');

  // 3. Cross-scale Z10 reference repair: a large connected +600 m phantom Z13 coastal shelf touching rolling 40 m
  //    hills (reproducing Iceland 65N Z13 vs clean Z10) is replaced seamlessly by the clean Z10 reference elevation!
  const z10 = new Float32Array(n * n);
  const z13 = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const hClean = x < 28 ? -4.0 : Math.min(80, (x - 28) * 2.2);
      z10[y * n + x] = hClean;
      z13[y * n + x] = hClean;
    }
  }
  // Inject a huge 20x16 +580 m corrupted Z13 mosaic patch straddling the shoreline AND touching land on the right
  for (let y = 20; y < 36; y++) for (let x = 14; x < 34; x++) z13[y * n + x] = 580.0;
  const resRef = despikeCoastalDem(z13, n, n, step, z10);
  assert.ok(resRef.refReplaced >= 300, `expected Z10 cross-scale repair of phantom shelf, got ${resRef.refReplaced}`);
  assert.ok(z13[28 * n + 20] <= 0.5, `phantom ocean mountain erased back to sea level, got ${z13[28 * n + 20]}`);
  assert.ok(Math.abs(z13[28 * n + 32] - z10[28 * n + 32]) < 5.0, 'corrupted shoreline falls back to clean Z10 hill');
  assert.ok(Math.abs(z13[5 * n + 50] - z10[5 * n + 50]) < 0.01, 'healthy Z13 cells outside patch stay untouched');
});

test('curated LANDFALL_SCENARIOS catalog has valid metadata, period flags, unique IDs, and clean stage URLs', () => {
  const validCategories = new Set(SCENARIO_CATEGORIES.filter((c) => c.id !== 'all').map((c) => c.id));
  const seenIds = new Set();
  assert.ok(LANDFALL_SCENARIOS.length >= 18, `expected curated catalog of >= 18 scenarios, got ${LANDFALL_SCENARIOS.length}`);

  for (const sc of LANDFALL_SCENARIOS) {
    assert.ok(!seenIds.has(sc.id), `duplicate scenario id: ${sc.id}`);
    seenIds.add(sc.id);
    assert.ok(validCategories.has(sc.category), `${sc.id}: invalid category ${sc.category}`);
    assert.ok(sc.title && sc.yearLabel && sc.shipLabel && sc.placeLabel && sc.summary, `${sc.id}: missing card metadata`);
    if (sc.colors) assert.ok(Object.hasOwn(SHIP_COLORS, sc.colors), `${sc.id}: unknown ship colors ${sc.colors}`);
    if (sc.enemyColors) assert.ok(Object.hasOwn(SHIP_COLORS, sc.enemyColors), `${sc.id}: unknown enemyColors ${sc.enemyColors}`);

    // Verify stale query params from a prior scenario (castles/broadside/year/colors/fleet) are cleanly stripped
    const dirtyHref = 'https://example.test/ocean.html?castles=1&broadside=1&fleet=pinta:enemy&enemyColors=jolly-roger&enemyName=Stale&consortNames=Old&continue=1&year=1550';
    const url = scenarioStageURL(dirtyHref, sc);
    assert.equal(url.searchParams.get('scenarioPreset'), sc.id, `${sc.id}: scenarioPreset param`);
    assert.equal(url.searchParams.get('continue'), null, `${sc.id}: strips continue=1 so scenarios never hijack career`);
    if (sc.year !== undefined) {
      assert.equal(Number(url.searchParams.get('year')), sc.year, `${sc.id}: preserves scenario year ${sc.year}`);
    }
    if (sc.castles) {
      assert.equal(url.searchParams.get('castles'), '1', `${sc.id}: emits castles=1`);
      assert.equal(url.searchParams.get('broadside'), null, `${sc.id}: strips broadside`);
    } else {
      assert.equal(url.searchParams.get('castles'), null, `${sc.id}: strips stale castles=1`);
    }
    if (sc.fleet) {
      assert.equal(url.searchParams.get('follower'), '1', `${sc.id}: enables follower for fleet`);
    } else if (!sc.broadside && !sc.castles) {
      assert.equal(url.searchParams.get('follower'), '0', `${sc.id}: disables stray follower`);
    }
    if (sc.consortNames) {
      assert.equal(url.searchParams.get('consortNames'), sc.consortNames, `${sc.id}: preserves consortNames`);
    } else {
      assert.equal(url.searchParams.get('consortNames'), null, `${sc.id}: strips stale consortNames`);
    }
  }

  // Legacy scenario URLs still resolve cleanly
  const legacy = scenarioStageURL('https://example.test/', 'jamestown-1610');
  assert.equal(legacy.searchParams.get('region'), 'jamestown');
  assert.equal(legacy.searchParams.get('year'), '1610');

  // Cape Horn Flying Cloud scenario & subantarctic landmark region
  const hornRegion = resolveGlobalCoastalRegion({ id: 'cape-horn', year: 1851 });
  assert.equal(hornRegion.id, 'cape-horn');
  assert.equal(hornRegion.name, 'Cape Horn · Isla Hornos');
  assert.equal(hornRegion.hasColonialPort, false);
  assert.equal(hornRegion.steepIslandDem, true);
  assert.equal(hornRegion.coastalArchetype, 'fjord-cliff');
  const hornUrl = scenarioStageURL('https://example.test/', 'cape-horn-flying-cloud-1851');
  assert.equal(hornUrl.searchParams.get('region'), 'cape-horn');
  assert.equal(hornUrl.searchParams.get('ship'), 'flying-cloud');
  assert.equal(hornUrl.searchParams.get('colors'), 'usa');
  assert.equal(hornUrl.searchParams.get('year'), '1851');
  assert.equal(hornUrl.searchParams.get('astroDate'), '1851-07-23T15:30:00Z');
  assert.equal(Number(hornUrl.searchParams.get('swellHs')), 4.8);
});
