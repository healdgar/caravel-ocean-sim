// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression & architectural test suite for Playtest Loop 4 (#359) deliverables:
//   1. Hair & beard compMask contract, captain-female anchor & forehead seam, age-58 tonsure gate, natural auburn pigment
//   2. Board armies garrison plaza clearance, subdued 1550s livery & per-soldier variety, contrapposto/patrol GPU step
//   3. IndexedDB board-keep LRU & QuotaExceededError resilience, featured Venice 1550 port preset, forest heap headroom
//   4. Lisbon Tagus estuary departure route & non-oscillating suggestSeaRoomHeading fairway lock
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import {
  HAIR_BODY_ANCHORS,
  hairContinuumFitWordsFor,
  hairContinuumShiftsFor,
} from '../js/hair-continuum.js';
import {
  CREW_CONTINUUM_MATERIAL,
  HAIR_CONTINUUM_MATERIAL,
  crewContinuumGarmentStandWGSL,
  crewContinuumHairStandWGSL,
  crewContinuumStandWGSL,
} from '../js/wgsl/crew-continuum.js';
import { packCrewFaceW } from '../js/crew-components.js';
import {
  boardArmyLiveryForHost,
  boardArmySoldierAttire,
  selectGarrisonMusterSite,
} from '../js/board-armies.js';
import {
  BOARD_KEEP_CAREER,
  BOARD_KEEP_MAX_ENTRIES,
  keepBoard,
  keptBoard,
} from '../js/board-keep.js';
import {
  HISTORICAL_1550_PORTS,
  OLD_WORLD_SEA_BEARINGS,
  computeColonyGrowthProfile,
  createCoastalViews,
  estimateLocalClimateProfile,
  generateProceduralCoastalPack,
  resolveGlobalCoastalRegion,
} from '../js/coastal-world.js';
import { terrainSample } from '../js/terrain-model.js';
import {
  resolveWarpQuery,
  searchLocalPlaces,
} from '../js/warp.js';
import {
  hasForestFullUpgradeHeadroom,
} from '../js/forest-scenery.js';
import {
  planPortDepartureRoute,
  suggestSeaRoomHeading,
} from '../js/voyage-piloting.js';

// -----------------------------------------------------------------------------
// Deliverable 1: Hair styles, beards, captain-female anchor, tonsure gate, pigment
// -----------------------------------------------------------------------------

test('D1: captain-female has measured HAIR_BODY_ANCHORS scalp offset & scalpFit', () => {
  const anchor = HAIR_BODY_ANCHORS['captain-female'];
  assert.ok(anchor, 'captain-female anchor must exist');
  assert.equal(anchor.sex, 'female');
  assert.ok(anchor.scalp[1] > 0.002 && anchor.scalp[1] < 0.008, 'crownY delta matches +4.1 mm measurement');
  assert.ok(anchor.scalp[2] < -0.002, 'midZ shift aligns female captain cranium');
  assert.ok(Array.isArray(anchor.scalpFit) && anchor.scalpFit[2] > 0, 'foreheadPushZ_m seats hairline flush');
  const shifts = hairContinuumShiftsFor('captain-female');
  assert.equal(shifts[3], 1, 'female flag must be 1');
  const [scalpFitWord] = hairContinuumFitWordsFor('captain-female');
  assert.ok((scalpFitWord & 0x80000000) !== 0, 'scalpFit word must activate humanHairFitPoint');
});

test('D1: crew-continuum WGSL implements #359 compMask contract, age-58 tonsure gate, forehead tuck & natural auburn pigment', () => {
  const hairStand = crewContinuumHairStandWGSL();
  const crewMat = CREW_CONTINUUM_MATERIAL.wgsl();
  const hairMat = HAIR_CONTINUUM_MATERIAL.wgsl();

  // Explicit female 1..5 -> 6, 5, 7, 8, 0
  assert.match(hairStand, /if\(hairCode==1u\)\{scalpType=6u;\}/);
  assert.match(hairStand, /else if\(hairCode==2u\)\{scalpType=5u;\}/);
  assert.match(hairStand, /else if\(hairCode==3u\)\{scalpType=7u;\}/);
  assert.match(hairStand, /else if\(hairCode==4u\)\{scalpType=8u;\}/);
  assert.match(hairStand, /else if\(hairCode==5u\)\{scalpType=0u;\}/);

  // Explicit male 1..5 -> 1, 0, 2, 3, scalpGone
  assert.match(hairStand, /if\(hairCode==1u\)\{scalpType=1u;\}/);
  assert.match(hairStand, /else if\(hairCode==2u\)\{scalpType=0u;\}/);
  assert.match(hairStand, /else if\(hairCode==3u\)\{scalpType=2u;\}/);
  assert.match(hairStand, /else if\(hairCode==4u\)\{scalpType=3u;\}/);
  assert.match(hairStand, /else if\(hairCode==5u\)\{scalpGone=true;\}/);

  // Explicit beard bit 8 (256) honors clean-shaven (beardCode == 0)
  assert.match(hairStand, /explicitBeard=\(compMask&256u\)!=0u/);
  assert.match(hairStand, /else if\(explicitBeard\)\{beardGone=true;\}/);

  // Truncation decode (never round) compatible with packCrewFaceW
  const packedCleanShaven = packCrewFaceW(1.0, 2 | (0 << 6) | 256, false);
  const decodedMask = Math.trunc((-packedCleanShaven) * 0.5);
  assert.equal(decodedMask & 7, 2);
  assert.equal((decodedMask >> 6) & 3, 0);
  assert.equal((decodedMask & 256) !== 0, true);

  // Age-58 tonsure gate (elderByte >= 92u) synced across hairStand, crewScalpMode, and crewContinuumVarying
  assert.match(hairStand, /isElder58=\(\(rec\.spare\.w>>8u\)&255u\)>=92u/);
  assert.match(crewMat, /if\(hairCode==5u\)\{return 0\.0;\}/);
  assert.match(crewMat, /isElder58=\(\(spareW>>8u\)&255u\)>=92u/);
  assert.match(crewMat, /foreBase=select\(crownY-0\.044,crownY-0\.036,female\)/);

  // Natural auburn pigment applied in both body and strand hair materials
  assert.match(crewMat, /fn crewNaturalHairPigment/);
  assert.match(hairMat, /fn crewNaturalHairPigment/);

  // Bidirectional cross-sex skull height delta (sailor-male 1.7721 m <-> villager-female 1.6898 m = 8.23 cm):
  // lowers male Short Cropped (type 0) onto female captain crown AND lifts female deckhand hair (types 5..8) onto sailor-male crown.
  assert.match(hairStand, /let hairMeshIsFemale=scalpType>=5u&&scalpType<=8u/);
  assert.match(hairStand, /vec3f\(0\.0,-0\.0823,0\.0015\)/);
  assert.match(hairStand, /vec3f\(0\.0,0\.0823,-0\.0044\)/);
  assert.match(hairStand, /let scalpFit=select\(crewHairInfo\.counts\.y,0u,bodyFemale&&!hairMeshIsFemale\)/);
});

// -----------------------------------------------------------------------------
// Deliverable 2: Board armies placement, livery, and per-soldier variety
// -----------------------------------------------------------------------------

test('D2: idle garrison relocates clear of Lisbon central market square onto outer citadel/perimeter ground', () => {
  const site = selectGarrisonMusterSite({
    cx: 4,
    cz: -3,
    px: 0,
    pz: 0,
    placeRadius: 65,
    hostSeed: 7,
    sampleGround: (x, z) => 3 + Math.max(0, x * 0.08),
    clearOfObstacles: () => true,
  });
  assert.equal(site.relocated, true);
  assert.ok(Math.hypot(site.x, site.z) >= 38, `garrison must sit >= 38 m from plaza center, got ${Math.hypot(site.x, site.z).toFixed(1)} m`);
});

test('D2: boardArmyLiveryForHost mutes neon yellow sigils into authentic 1550s broadcloth with per-soldier variation', () => {
  const livery = boardArmyLiveryForHost({ house: 1, sigilHue: [0xffee00, 0xffff00] });
  assert.ok(Math.max(...livery.shirt) <= 0.305, `shirt must stay subdued broadcloth, got ${livery.shirt}`);
  assert.ok(Math.max(...livery.trousers) <= 0.165, `trousers must never be neon yellow, got ${livery.trousers}`);

  const a = boardArmySoldierAttire(livery, 1001, false);
  const b = boardArmySoldierAttire(livery, 1002, false);
  const c = boardArmySoldierAttire(livery, 1003, false);
  assert.ok(Math.max(...a.trousers) <= 0.175 && Math.max(...b.trousers) <= 0.175);
  const masks = new Set([a.compMask, b.compMask, c.compMask]);
  assert.ok(masks.size >= 2, 'soldiers must receive varied hair/beard grooming masks');
  assert.ok((a.compMask & 256) !== 0, 'soldiers set explicit beard bit for deterministic grooming');
});

// -----------------------------------------------------------------------------
// Deliverable 3: board-keep LRU/QuotaExceededError, Venice preset, forest headroom
// -----------------------------------------------------------------------------

function createQuotaIndexedDB(maxBlobs = 2) {
  const store = new Map();
  let puts = 0;
  let quotaHits = 0;
  const fullBlobCount = () => {
    let n = 0;
    for (const v of store.values()) if (v && !v.__ref) n++;
    return n;
  };
  const later = (fn) => setTimeout(fn, 0);
  const idb = {
    store,
    get quotaHits() { return quotaHits; },
    get puts() { return puts; },
    open() {
      const asked = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      later(() => {
        asked.result = {
          objectStoreNames: { contains: () => true },
          close() {},
          createObjectStore() {},
          transaction(_name, mode) {
            const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
            let failed = false;
            const ops = [];
            tx.objectStore = () => ({
              put(value, key) {
                puts++;
                ops.push(() => {
                  const isFull = value && !value.__ref;
                  const alreadyExists = store.has(key) && !store.get(key)?.__ref;
                  if (isFull && !alreadyExists && fullBlobCount() >= maxBlobs) {
                    quotaHits++;
                    const err = new Error('Storage quota exceeded');
                    err.name = 'QuotaExceededError';
                    throw err;
                  }
                  store.set(key, structuredClone(value));
                });
                return { result: key };
              },
              get(key) {
                const req = { result: store.has(key) ? structuredClone(store.get(key)) : undefined, onsuccess: null, onerror: null };
                later(() => req.onsuccess?.());
                return req;
              },
              getAllKeys() {
                const req = { result: [...store.keys()], onsuccess: null, onerror: null };
                later(() => req.onsuccess?.());
                return req;
              },
              delete(key) {
                ops.push(() => store.delete(key));
                return { result: undefined };
              },
              clear() {
                ops.push(() => store.clear());
                return { result: undefined };
              },
            });
            later(() => {
              if (mode === 'readwrite') {
                try {
                  for (const op of ops) op();
                } catch (err) {
                  failed = true;
                  tx.error = err;
                  tx.onerror?.();
                  return;
                }
              }
              if (!failed) tx.oncomplete?.();
            });
            return tx;
          },
        };
        asked.onsuccess?.();
      });
      return asked;
    },
  };
  return idb;
}

test('D3: keepBoard enforces LRU eviction, uses compact career __ref pointer, and recovers from QuotaExceededError silently', async () => {
  const idb = createQuotaIndexedDB(2);
  const sampleBoard = (day) => ({
    version: 3, span: 8192, year: 1550, day, places: [],
    buildings: { count: 0, stand: [], form: [], kinds: [], quarter: [], state: [] },
    works: { fences: [], wheels: [] },
  });
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    // Store 3 distinct runtime ports against a tight 2-blob quota: 3rd hits QuotaExceededError, evicts oldest, succeeds!
    assert.equal(await keepBoard({ port: 'saba', year: 1550, program: 'p', day: 10, board: sampleBoard(10), world: Uint8Array.of(1, 2) }, idb, { maxEntries: BOARD_KEEP_MAX_ENTRIES }), true);
    assert.equal(await keepBoard({ port: 'venice', year: 1550, program: 'p', day: 20, board: sampleBoard(20), world: Uint8Array.of(3, 4) }, idb, { maxEntries: BOARD_KEEP_MAX_ENTRIES }), true);
    // Verify careerKey uses tiny __ref pointer (no double blob storage!)
    assert.ok(idb.store.get('saba:career')?.__ref === 'saba:1550:career', 'careerKey must store compact __ref pointer');
    assert.equal(await keepBoard({ port: 'pemaquid', year: 1550, program: 'p', day: 30, board: sampleBoard(30), world: Uint8Array.of(5, 6) }, idb, { maxEntries: BOARD_KEEP_MAX_ENTRIES }), true);

    assert.ok(idb.quotaHits >= 1, 'test must exercise QuotaExceededError recovery path');
    assert.equal(warnings.length, 0, `QuotaExceededError recovery must emit zero console warnings, got: ${warnings}`);
    const pemaquid = await keptBoard('pemaquid', 1552, { clock: BOARD_KEEP_CAREER, idb });
    assert.equal(pemaquid?.day, 30, 'career __ref lookup must resolve kept world seamlessly');
  } finally {
    console.warn = origWarn;
  }
});

test('D3: featured Venice preset resolves to a 1550 Mediterranean Tier-4 port instead of an empty marsh', async () => {
  assert.ok(HISTORICAL_1550_PORTS.some((p) => p.id === 'venice'), 'venice must exist in HISTORICAL_1550_PORTS');
  assert.equal(OLD_WORLD_SEA_BEARINGS.venice, 155);

  const matches = searchLocalPlaces('Venice', 3);
  assert.equal(matches[0]?.regionId, 'venice', 'Venice search must match curated 1550 venice port first');
  const resolved = await resolveWarpQuery('Venice');
  assert.equal(resolved.mode, 'preset');
  assert.equal(resolved.regionId, 'venice');
  assert.equal(resolved.year, 1550);

  const region = resolveGlobalCoastalRegion('venice');
  assert.equal(region.id, 'venice');
  const growth = computeColonyGrowthProfile(region, 1550);
  assert.equal(growth.colonized, true);
  assert.equal(growth.crown, 'venice');
  assert.ok(growth.pierCount >= 2, 'Venice must generate multi-quay waterfront');
  assert.ok(growth.targetBuildingCount >= 18, 'Venice must generate a real Renaissance port skyline');

  const climate = estimateLocalClimateProfile(region.latitude, region.longitude, region);
  assert.equal(climate.forestPackKind, 'temperate', 'Venice must use temperate broadleaf wood, never boreal northern marsh');
  assert.ok(climate.coldestMonthTempC > 2.0, `Venice mild Adriatic winter must stay > 2°C, got ${climate.coldestMonthTempC}`);

  // Venice harbor proximity & authentic shallow Venetian Lagoon bathymetry (never 92 m abyss specks on the horizon!)
  const pack = generateProceduralCoastalPack('venice', { size: 129, biomeSize: 128, albedoSize: 128, vegetationCandidates: 4000 });
  const views = createCoastalViews(pack.region, pack.heights, pack.port);
  const distToPort = Math.hypot(views.coast.x - pack.port.center.x, views.coast.z - pack.port.center.z);
  const coastDepth = -terrainSample(pack.heights, views.coast.x, views.coast.z, pack.region);
  assert.ok(distToPort >= 200 && distToPort <= 550, `Venice coast view must sit near the waterfront (200..550 m), got ${distToPort.toFixed(0)} m`);
  assert.ok(coastDepth >= 5.0 && coastDepth <= 22.0, `Venice coast view must sit in shallow anchorable lagoon water (5..22 m), got ${coastDepth.toFixed(1)} m`);
});

test('D3: hasForestFullUpgradeHeadroom guards multi-GiB full forest upgrades against JS heap exhaustion', () => {
  const portugalBytes = 1034.2 * 1024 * 1024;
  const northernBytes = 1486.6 * 1024 * 1024;
  const sabaBytes = 245.4 * 1024 * 1024;
  const chromeTab = { usedJSHeapSize: 480 * 1024 * 1024, jsHeapSizeLimit: 4294 * 1024 * 1024 };
  const chromeWarped = { usedJSHeapSize: 1500 * 1024 * 1024, jsHeapSizeLimit: 4294 * 1024 * 1024 };
  assert.equal(hasForestFullUpgradeHeadroom(portugalBytes, chromeTab), false, '1.03 GB portugal stays compact on 4.3 GB browser tab');
  assert.equal(hasForestFullUpgradeHeadroom(northernBytes, chromeTab), false, '1.49 GB northern stays compact on 4.3 GB browser tab');
  assert.equal(hasForestFullUpgradeHeadroom(sabaBytes, chromeTab), true, '245 MB saba fits cleanly on fresh tab');
  assert.equal(hasForestFullUpgradeHeadroom(sabaBytes, chromeWarped), false, '245 MB saba drops to compact when cumulative heap is elevated');
  assert.equal(hasForestFullUpgradeHeadroom(northernBytes, null), true, 'absent performance.memory preserves full eligibility');
  assert.equal(hasForestFullUpgradeHeadroom(10 * 1024 * 1024, chromeWarped), true, 'small subtropical packs always fit');
});

// -----------------------------------------------------------------------------
// Deliverable 4: Lisbon Tagus estuary departure & non-oscillating sea-room heading
// -----------------------------------------------------------------------------

test('D4: suggestSeaRoomHeading locks onto Tagus fairway without 217° <-> 262° bank ping-pong', () => {
  // Synthetic Tagus-like gorge oriented along 247.5° true (±8° deep channel, shallow banks at 225° and 270°).
  const gorgeTerrain = {
    height(x, z) {
      const dist = Math.hypot(x, z);
      if (dist < 180) return -14;
      const brg = ((Math.atan2(x, -z) * 180 / Math.PI) % 360 + 360) % 360;
      const off = Math.abs((((brg - 247.5 + 540) % 360) - 180));
      if (off <= 12) return -16; // Deep Tagus fairway out past 6 km
      if (off <= 25 && dist < 850) return -8;
      return 12; // North & south Tagus banks
    },
  };
  const boat = { x: 0, z: 0 };
  const fromPos = { lat: 38.702, lon: -9.145 };
  const dest = { lat: 38.78, lon: -9.55, name: 'Off Cabo da Roca' };

  const fromSouthHeading = suggestSeaRoomHeading({ boat, terrain: gorgeTerrain, fromPos, headingDeg: 225, destination: dest, variation: 8 });
  const fromNorthHeading = suggestSeaRoomHeading({ boat, terrain: gorgeTerrain, fromPos, headingDeg: 270, destination: dest, variation: 8 });
  assert.ok(Math.abs(fromSouthHeading.courseTrue - 247.5) <= 8, `expected fairway lock ~247.5°, got ${fromSouthHeading.courseTrue}`);
  assert.ok(Math.abs(fromNorthHeading.courseTrue - 247.5) <= 8, `expected fairway lock ~247.5° from opposite bank too, got ${fromNorthHeading.courseTrue}`);
  assert.ok(Math.abs(fromSouthHeading.courseTrue - fromNorthHeading.courseTrue) <= 8, 'must never oscillate between 225° and 270°');

  // Verify Lisbon -> Off Cabo da Roca departure route inserts a clean Tagus offing/channel leg
  const lisbon = HISTORICAL_1550_PORTS.find((p) => p.id === 'lisbon');
  const route = planPortDepartureRoute({
    fromPos,
    destination: dest,
    originPort: lisbon,
    terrain: gorgeTerrain,
    boat,
  });
  assert.ok(route && route.waypoints.length >= 2, 'Lisbon -> Cabo da Roca must plan seaward offing/channel departure');
  assert.ok(Math.abs(route.courseTrue - 247.5) <= 15, `departure course should follow Tagus fairway (~247°), got ${route.courseTrue}`);
});

// -----------------------------------------------------------------------------
// Round 3 (#369): Quarterdeck female deckhand hairline + Pemaquid GPU perf
// -----------------------------------------------------------------------------

test('R3: physical body sex encoded in beardShift.w separates batch grooming sex from skull height (female deckhands on sailor-male)', () => {
  const hairStand = crewContinuumHairStandWGSL();
  const drawSrc = fs.readFileSync(new URL('../js/crew-continuum-draw.js', import.meta.url), 'utf8');

  assert.match(drawSrc, /hairShifts\[7\]\s*=\s*bodyIsFemale\s*\?\s*1\s*:\s*-1;/, 'crew-continuum-draw encodes physical body sex in beardShift.w');
  assert.match(hairStand, /let batchFemale=crewHairInfo\.scalpShift\.w>0\.5;/, 'hairStand reads batch grooming sex from scalpShift.w');
  assert.match(
    hairStand,
    /let bodyFemale=select\(batchFemale,crewHairInfo\.beardShift\.w>0\.5,abs\(crewHairInfo\.beardShift\.w\)>0\.5\);/,
    'hairStand resolves physical body sex from beardShift.w with fallback to batchFemale when 0',
  );
  assert.match(hairStand, /let female=batchFemale\|\|actorFemale;/, 'hairStand selects female styles from batchFemale or actorFemale');
});

test('R3: cold-weather garments cap pose slack, clear CONTINUUM_IMPORTANT_FLAG, skip redundant shadows & dry submerged captures, and forest yields to shared pixel error', () => {
  const garmentStand = crewContinuumGarmentStandWGSL();
  const afloatStand = crewContinuumStandWGSL(false);
  const ashoreStand = crewContinuumStandWGSL(true);
  const drawSrc = fs.readFileSync(new URL('../js/crew-continuum-draw.js', import.meta.url), 'utf8');
  const forestSrc = fs.readFileSync(new URL('../js/forest-scenery.js', import.meta.url), 'utf8');
  const terrainSrc = fs.readFileSync(new URL('../js/terrain.js', import.meta.url), 'utf8');

  // Garment LOD slack capped to physical torso/drape clearance instead of 1.14-1.30 m hem outliers
  assert.match(garmentStand, /let baseSlack=min\(crewGarmentRig\[0\]\.y,min\(crewBodyRig\[0\]\.y,0\.22\)\);/);
  assert.match(garmentStand, /var flags=body\.tag\.x&\(~CONTINUUM_IMPORTANT_FLAG\);/);
  // Tight non-redundant additive slack on living bodies (still > worst-case pieceSlack)
  assert.match(afloatStand, /crewStandRig\[0\]\.y\+0\.02/);
  assert.match(ashoreStand, /crewStandRig\[0\]\.y\+0\.06/);

  // Redundant garment shadow & dry-deck / hair / garment submerged capture elimination
  assert.match(drawSrc, /garmentScene\.setShadows\(false\);/);
  assert.doesNotMatch(drawSrc, /garmentScene\.drawShadow\(/);
  assert.match(drawSrc, /batchCanSubmerge\s*=\s*sea\s*&&\s*anySubmerge;/);
  assert.match(drawSrc, /if\s*\(!above\s*&&\s*!batchCanSubmerge\)\s*return;/);
  assert.doesNotMatch(drawSrc, /hairCapture\(\)\?\.draw\(/);
  assert.doesNotMatch(drawSrc, /garmentCapture\(\)\?\.draw\(/);

  // Forest horizon card thinning yields smoothly to the ONE shared continuumPixelError() scalar
  assert.match(forestSrc, /continuumPixelError\(\)\s*\/\s*CONTINUUM_BASE_PIXEL_ERROR/);
  assert.match(forestSrc, /fp\.minPixels\*coarsening\*coarsening/);
  assert.match(forestSrc, /scene\.setProfile\(coarsening>1\.001\?\{\.\.\.fp,minPixels:minPx\}:'forest'\)/);

  // Clean terrain teardown references discovery?.upgradedPack (zero ReferenceError on pagehide/destroy)
  assert.match(terrainSrc, /if\(discovery\?\.upgradedPack\)\{/);
  assert.doesNotMatch(terrainSrc, /if\(upgradedPack\)\{/);
});
