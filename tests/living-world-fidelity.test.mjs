// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression tests for living-world fidelity across New World / Indigenous life,
// European economy & discourse, global climates / marine biogeography / astronomy,
// and musculoskeletal multi-skill & continuum GPU hooks.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { buildHerdsFromBoardPlaces, regionalArchitectureStyleFor } from '../js/old-world-board.js';
import {
  africanDescentShareForPort,
  colonialIndigenousShareForPort,
  regionalCultureForPort,
  regionalWeaveCodeForCulture,
  resolveTownLookSlot,
  buildTownGenomesData,
  townLooks,
  townsfolkBodiesFor,
} from '../js/townsfolk.js';
import { createCompany, egyptianGroomCompMask } from '../js/crew.js';
import { CREW_CONTINUUM_BODIES } from '../js/crew-continuum.js';
import {
  HISTORICAL_COLONIAL_PORTS,
  estimateLocalClimateProfile,
  buildCityTypeGeometry,
  applyAridDuneRelief,
} from '../js/coastal-world.js';
import { COLONIAL_TOWNS, GLOBAL_HISTORIC_CITIES } from '../js/colonial-towns.js';
import { OLD_WORLD_LAND, boardTownHeld } from '../js/old-world.js';
import { ANCESTRY_ALLELE_POOLS, foundingPoolForPerson, sampleFounderHumanGenome, expressHumanPhenotype } from '../js/human-genome.js';
import { ADDITIONAL_DESIGNS } from '../js/models/additional.js';
import { VESSEL_COLOURS_PENNANT } from '../js/wgsl/ship-colours.js';
import { ANIMAL_TYPE, ANIMAL_CONTINUUM_TYPES, LIVESTOCK_TEXTURE_ASSETS, LIVESTOCK_DETAIL_ASSETS } from '../js/animal-continuum.js';
import { getWildlifeGameMeshes } from '../js/models/wildlife-game-meshes.js';
import { indigenousVoiceClipForCulture } from '../js/audio.js';
import { resolveShipTongueAndPort, resolveCommandVoiceSpec } from '../js/command-voices.js';
import {
  createIntelLedger,
  normalizeIntelLedger,
  applyShipwreckRecovery,
} from '../js/career-save.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { marketRegion, marketQuote, ensureCareerLedger } from '../js/career-trade.js';
import { CAREER_CROWNS } from '../js/career-fleet-standing.js';
import { SHIP_COLORS, CROWN_SHIP_COLORS } from '../js/ship-colors.js';
import { computeCorsairPatrolZone } from '../js/career-charters.js';
import { mateCounsel } from '../js/mate-counsel.js';
import { describePortLandmark } from '../js/ashore-discourse.js';
import { caravanPeopleWaySeeds } from '../js/herds.js';
import { PLACE_LANDMARKS } from '../js/place-landmarks.js';
import { FORT_RECORDS } from '../js/fort-records.js';
import { marineFloraBasinCode } from '../js/marine-flora.js';
import { marineFaunaBasinCode } from '../js/marine-fauna.js';
import { MEADOW_SWARDS, packMeadowSward, buildMeadowCoverMap } from '../js/meadow-grass.js';
import { meadowClimateProfile, meadowSeasonMetrics } from '../js/meadow-phenology.js';
import { bakeMeadowGroundFields, MEADOW_GROUND } from '../js/meadow-crops.js';
import { createCityTargets } from '../js/city-targets.js';
import { prevailingWind } from '../js/voyage/ocean-climate.js';
import { ACRUX_TUPLE, CANOPUS_TUPLE } from '../js/star-catalog.js';
import { computeAstronomy, celestialNavigationSight } from '../js/astronomy.js';
import { ENCOUNTER_ARCHETYPES, pickEncounterArchetype } from '../js/voyage/encounters.js';
import {
  TRADE_VESSEL_ARCHETYPES,
  getTradeVesselArchetype,
  regionalVesselStyleFor,
} from '../js/trade-vessels.js';
import { SHIP_CONTINUUM_ASSETS, SHIP_CONTINUUM_BODIES } from '../js/ship-continuum.js';
import { CAIRN_ARCHITECTURAL_TEMPLATES } from '../js/cairn-primitives.js';
import { CITY_BUILDING_TYPES, CITY_TYPE, CITY_TYPED_FLOATS, compileCityBuildingType } from '../js/old-world-buildings.js';
import {
  WILDLIFE_BIRD_SEED_FLOATS,
  WILDLIFE_FIELD_STATE,
  WILDLIFE_GROUND_SEED_FLOATS,
  buildWildlifeFromBoard,
  wildlifeBiomeProfileFor,
} from '../js/wildlife-ecology.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---- 1. New World, Indigenous Sovereignty, Demographics & Voices ----

test('pre-contact Indigenous settlements never receive Day-0 European starter livestock', () => {
  const LAND = { PASTURE: 1, FALLOW: 2, OLIVES: 3, CORN: 4, WOOD: 5, SCRUB: 6 };
  const baseArgs = {
    places: [{ id: 0, x: 0, z: 0, earthen: false, role: 'village' }],
    fields: [{ x: 40, z: 0, heading: 0, place: 0 }],
    uses: [{ kind: LAND.PASTURE }],
    town: { urban: {}, inland: {} },
    grid: {},
    ox: 0,
    oz: 0,
    heightAt: () => 5.0,
    edgeOf: () => 25.0,
    inside: () => true,
    nearPad: () => false,
    streetEdge: () => 30.0,
    LAND,
    fieldAt: (f) => (f === baseArgs.town.urban ? 0.0 : 40.0),
    herdsByPlace: null,
  };

  const indOut = buildHerdsFromBoardPlaces({ ...baseArgs, indigenousOnly: true });
  assert.equal(indOut, null, 'indigenousOnly board must not spawn Old World cattle/sheep/swine');

  const earthenOut = buildHerdsFromBoardPlaces({
    ...baseArgs,
    places: [{ id: 0, x: 0, z: 0, earthen: true, role: 'village' }],
    indigenousOnly: false,
  });
  assert.equal(earthenOut, null, 'earthen Indigenous places must not spawn Old World starter livestock');

  const euroOut = buildHerdsFromBoardPlaces({ ...baseArgs, indigenousOnly: false });
  assert.ok(euroOut instanceof Float32Array && euroOut.length > 0, 'European village without live herds still gets starter herds on pasture');
});

test('bohio/caney far blocks use palm thatch material 15 and olive/vine crops are latitude-gated', () => {
  const src = readSrc('js/old-world-board.js');
  assert.match(src, /bohio:\s*\['BOHIO',\s*CITY_ROOF\.PYRAMID,\s*15,/, 'bohio far block uses palm thatch wall material 15');
  assert.match(src, /caney:\s*\['CANEY',\s*CITY_ROOF\.GABLE,\s*15,/, 'caney far block uses palm thatch wall material 15');
  assert.match(src, /olivesGrowHere\s*=/, 'BOARD_HELD.CLOSE olive conversion checks latitude bounds');
  assert.match(src, /vinesGrowHere\s*=/, 'BOARD_HELD.VINE vineyard conversion checks latitude bounds');
});

test('colonial demographics reflect African and Indigenous populations and Indigenous role slots are distinct', () => {
  assert.equal(africanDescentShareForPort({ id: 'ribeira-grande', latitude: 14.91, longitude: -23.60 }), 0.75);
  assert.equal(africanDescentShareForPort({ id: 'angra', latitude: 38.65, longitude: -27.22 }), 0.10);
  assert.equal(africanDescentShareForPort({ id: 'callao', latitude: -12.06, longitude: -77.15 }), 0.18);
  assert.equal(africanDescentShareForPort({ id: 'salvador-da-bahia', latitude: -12.97, longitude: -38.51 }), 0.28);
  assert.equal(africanDescentShareForPort({ id: 'lisbon', latitude: 38.71, longitude: -9.14 }), 0.10);

  assert.ok(colonialIndigenousShareForPort({ id: 'callao', latitude: -12.06, longitude: -77.15 }) >= 0.35);
  assert.ok(colonialIndigenousShareForPort({ id: 'havana', latitude: 23.14, longitude: -82.35 }) > 0);
  assert.equal(colonialIndigenousShareForPort({ id: 'lisbon', latitude: 38.71, longitude: -9.14 }), 0);

  const chiefSlot = resolveTownLookSlot({ role: 'cacique', sex: 'm' }, 7, { indigenous: true });
  const healerSlot = resolveTownLookSlot({ role: 'behique', sex: 'm' }, 7, { indigenous: true });
  const sickSlot = resolveTownLookSlot({ role: 'villager', sex: 'm', sick: true }, 7, { indigenous: true });
  assert.ok([0, 16, 32].includes(chiefSlot), `chief maps to leadership slot (got ${chiefSlot})`);
  assert.ok([8, 24, 40].includes(healerSlot), `healer maps to shaman/healer slot (got ${healerSlot})`);
  assert.ok(sickSlot >= 44 && sickSlot <= 47, `sick soul maps to frail slot 44..47 (got ${sickSlot})`);

  const souls = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, sex: i % 2 ? 'f' : 'm', age: 28 }));
  const callaoGenomes = buildTownGenomesData({ souls }, souls.length, {
    indigenous: false,
    port: { id: 'callao', latitude: -12.06, longitude: -77.15, hasColonialPort: true },
  });
  assert.ok(callaoGenomes instanceof Uint32Array && callaoGenomes.length > 0);
  assert.ok(souls.some((s) => s.genome), 'buildTownGenomesData populates colonial genomes including Indigenous blend');
});

test('Callao Peruvian desert, Coro xeric scrub, Nagasaki 1571 founding, and Goa seat metadata are historically accurate', () => {
  const callao = estimateLocalClimateProfile(-12.06, -77.15);
  assert.equal(callao.koppenCode, 'BWh', `Callao should be BWh Humboldt coastal desert (got ${callao.koppenCode})`);
  assert.notEqual(callao.forestPackKind, 'subtropical', 'Callao hyper-arid desert must not trigger tropical palm rainforest');
  assert.ok(callao.annualPrecipMm < 60, `Callao rain must be hyper-arid (got ${callao.annualPrecipMm})`);

  const coro = estimateLocalClimateProfile(11.46, -69.57);
  assert.equal(coro.koppenCode, 'BSh', `Coro leeward dry coast should be BSh semi-arid (got ${coro.koppenCode})`);
  assert.ok(coro.annualPrecipMm < 450, `Coro rain should be semi-arid (got ${coro.annualPrecipMm})`);

  const nagPort = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'nagasaki');
  assert.ok(nagPort, 'Nagasaki belongs in HISTORICAL_COLONIAL_PORTS');
  assert.equal(nagPort.foundedYear, 1571);
  assert.equal(nagPort.crown, 'japan');

  const nagTown = COLONIAL_TOWNS.find((t) => t.id === 'nagasaki');
  assert.equal(nagTown?.founded, 1571);
  const goaTown = COLONIAL_TOWNS.find((t) => t.id === 'pangim');
  assert.ok(goaTown?.name.includes('Goa') && goaTown.seat >= 1.5);
});

test('Indigenous voice routing covers polity IDs and skips Old World/Asian ports; Ottoman vs Barbary voices are distinct', () => {
  assert.ok(indigenousVoiceClipForCulture('wabanaki-confederacy'), 'wabanaki polity maps to a real clip');
  assert.ok(indigenousVoiceClipForCulture('tsenacommacah-league'), 'tsenacommacah polity maps to a real clip');
  assert.ok(indigenousVoiceClipForCulture('confederacao-dos-tamoios'), 'tamoios polity maps to a real clip');
  assert.equal(indigenousVoiceClipForCulture('goa'), null, 'Goa must not play Indigenous Americas greeting');
  assert.equal(indigenousVoiceClipForCulture('malacca'), null, 'Malacca must not play Indigenous Americas greeting');
  assert.equal(indigenousVoiceClipForCulture('nagasaki'), null, 'Nagasaki must not play Indigenous Americas greeting');

  const ott = resolveShipTongueAndPort({ colors: 'ottoman' }, {});
  const bar = resolveShipTongueAndPort({ colors: 'barbary' }, {});
  assert.equal(ott.tongue, 'ottoman');
  assert.equal(bar.tongue, 'arabic');
  assert.notEqual(ott.port, bar.port);

  const ottFire = resolveCommandVoiceSpec('enemy-fire', {}, { boat: { colors: 'ottoman' } });
  const barFire = resolveCommandVoiceSpec('enemy-fire', {}, { boat: { colors: 'barbary' } });
  assert.ok(ottFire?.text && barFire?.text && ottFire.text !== barFire.text);
  assert.doesNotMatch(ottFire.text, /Loose the guns|Give fire/i, 'Ottoman combat call is Ottoman Turkish, not English');
  assert.doesNotMatch(barFire.text, /Loose the guns|Give fire/i, 'Barbary combat call is Arabic, not English');
});

// ---- 2. European Economy, Trade, Discourse, Caravans & Landmarks ----

test('intel ledger preserves tradeRumors and shipwreck recovery clears cargoCost', () => {
  const empty = createIntelLedger();
  assert.ok(Array.isArray(empty.tradeRumors));
  const norm = normalizeIntelLedger({
    tradeRumors: [{ portId: 'goa', good: 'spice', text: 'Pepper cheap at Goa', expiresMs: 999 }],
  });
  assert.equal(norm.tradeRumors.length, 1);
  assert.equal(norm.tradeRumors[0].portId, 'goa');

  const recovered = applyShipwreckRecovery(
    {
      career: { shipsLost: 0, cargo: { wine: 5 }, cargoCost: { wine: 320 } },
      vessel: { cargoTonnes: 5 },
    },
    {
      voyage: { true: { lat: 38, lon: -9 }, dr: { lat: 38, lon: -9 }, dateMs: 1000, log: [] },
      damage: { crewCasualties: { total: 20, able: 18, wounded: 0 } },
      shipName: 'Santa Maria',
      port: { name: 'Lisbon', latitude: 38.71, longitude: -9.14 },
    },
  );
  assert.deepEqual(recovered.career.cargo, {});
  assert.deepEqual(recovered.career.cargoCost, {});
});

test('era economy adds Venice crown, global market regions, salt board binding, and port price overrides', () => {
  assert.ok(CAREER_CROWNS.includes('venice'));
  assert.equal(CROWN_SHIP_COLORS.venice, 'venice');
  assert.ok(SHIP_COLORS.venice, 'Venice has ship color scheme');
  assert.equal(NEW_WORLD_ERA.powers.venice, 'Venetian');

  const saltGood = NEW_WORLD_ERA.goods.find((g) => g.id === 'salt');
  assert.equal(saltGood?.boardGood, 'salt', 'salt is bound to boardGood salt');

  assert.equal(marketRegion(NEW_WORLD_ERA, { id: 'angra', latitude: 38.65, longitude: -27.22 }), 'isles');
  assert.equal(marketRegion(NEW_WORLD_ERA, { id: 'buenaventura', latitude: 3.88, longitude: -77.07 }), 'peru');
  assert.equal(marketRegion(NEW_WORLD_ERA, { id: 'goa', latitude: 15.49, longitude: 73.83 }), 'india');
  assert.equal(marketRegion(NEW_WORLD_ERA, { id: 'malacca', latitude: 2.19, longitude: 102.25 }), 'asia');
  assert.equal(marketRegion(NEW_WORLD_ERA, { id: 'venice', latitude: 45.43, longitude: 12.34 }), 'med-east');

  const dateMs = Date.UTC(1550, 5, 1);
  const ledger = ensureCareerLedger({}, NEW_WORLD_ERA, dateMs);
  const lisbon = { id: 'lisbon', latitude: 38.71, longitude: -9.14, baseTier: 4 };
  const setubal = { id: 'setubal', latitude: 38.52, longitude: -8.89, baseTier: 2 };
  const porto = { id: 'porto', latitude: 41.14, longitude: -8.61, baseTier: 3 };
  const wineGood = NEW_WORLD_ERA.goods.find((g) => g.id === 'wine');

  const lisbonSalt = marketQuote(NEW_WORLD_ERA, ledger, lisbon, saltGood, dateMs).buy;
  const setubalSalt = marketQuote(NEW_WORLD_ERA, ledger, setubal, saltGood, dateMs).buy;
  assert.ok(setubalSalt < lisbonSalt, `Setúbal salt (${setubalSalt}) should undercut Lisbon (${lisbonSalt})`);

  const lisbonWine = marketQuote(NEW_WORLD_ERA, ledger, lisbon, wineGood, dateMs).buy;
  const portoWine = marketQuote(NEW_WORLD_ERA, ledger, porto, wineGood, dateMs).buy;
  assert.ok(portoWine < lisbonWine, `Porto wine (${portoWine}) should undercut Lisbon (${lisbonWine})`);

  const goaPatrol = computeCorsairPatrolZone({ id: 'goa', name: 'Goa', latitude: 15.49, longitude: 73.83 }, 'seed-goa');
  assert.ok(goaPatrol && /Arabian Sea|Goa|Malabar/i.test(String(goaPatrol.patrolLabel ?? '')), `Goa patrol uses Indian Ocean patrol waters (got ${JSON.stringify(goaPatrol)})`);
  assert.ok(goaPatrol.warrantShipName && !/Barbary|Salé|Algiers/i.test(goaPatrol.warrantShipName), 'Goa patrol warrant names an Indian Ocean raider');
});

test('mate counsel, ashore landmarks, caravan names, place landmarks, and fort records are regionally authentic', () => {
  const sevilleReply = mateCounsel('royal', {
    now: {
      where: { name: 'Seville' },
      realm: { name: 'Castile', monarch: 'Emperor Charles V', palace: 'Alcázar of Seville' },
    },
    town: { name: 'Seville', population: 60000, crown: 'spain' },
  });
  assert.ok(sevilleReply, 'royal counsel returns text for Seville');
  assert.match(sevilleReply, /Alcázar of Seville/i, 'Seville royal counsel names Seville palace');
  assert.doesNotMatch(sevilleReply, /Paço da Ribeira|João III/i, 'Seville royal counsel must not recite Lisbon palace/king');

  const goaDock = describePortLandmark({
    ref: { name: 'Ribeira Wharf', kind: 'wharf' },
    portName: 'Goa',
    year: 1564,
    region: { latitude: 15.49, longitude: 73.83, year: 1564 },
  });
  assert.doesNotMatch(goaDock.text, /Atlantic glare|1550|Barbary corsairs/i, 'Goa landmark prose adapts year, ocean, and threats');

  const tainoDock = describePortLandmark({
    ref: { name: 'Canoe Landing', kind: 'canoe' },
    portName: 'Xaraguá',
    year: 1550,
    region: { latitude: 18.5, longitude: -72.3 },
    indigenous: true,
  });
  assert.doesNotMatch(tainoDock.text, /harbour-master|customs|Barbary/i, 'Indigenous landing avoids European customs prose');

  const road = [{
    key: 'seville-road-1',
    mode: 'cart',
    good: 'wine',
    carts: 2,
    depart: 0,
    arrive: 100,
    points: [0, 0, 20, 0, 40, 0, 60, 0],
  }];
  const esPeople = caravanPeopleWaySeeds(road, { x: 0, z: 0 }, null, { culture: 'spanish' });
  const enPeople = caravanPeopleWaySeeds(road, { x: 0, z: 0 }, null, { culture: 'english' });
  assert.equal(esPeople.people, 2);
  assert.notEqual(esPeople.souls[0].surname, enPeople.souls[0].surname, 'Spanish and English caravan drivers draw from distinct surname pools');

  for (const id of ['porto', 'cadiz', 'santo-domingo', 'havana', 'san-juan', 'cartagena', 'veracruz', 'goa', 'malacca']) {
    assert.ok(PLACE_LANDMARKS[id]?.length > 0, `PLACE_LANDMARKS covers ${id}`);
  }
  for (const id of ['seville', 'cadiz', 'porto', 'la-coruna', 'setubal']) {
    assert.ok(FORT_RECORDS[id]?.forts?.length > 0, `FORT_RECORDS covers ${id}`);
  }
});

// ---- 3. Marine Biogeography, Climates, Celestial Navigation & Flora/Fauna ----

test('marine flora/fauna basin codes and WGSL gates separate Indo-Pacific, Atlantic/Caribbean, Eastern Pacific, and Mediterranean', () => {
  assert.equal(marineFloraBasinCode({ latitude: 23.14, longitude: -82.35 }), 0, 'Havana -> Atlantic/Caribbean (0)');
  assert.equal(marineFloraBasinCode({ latitude: 15.49, longitude: 73.83 }), 1, 'Goa -> Indo-Pacific (1)');
  assert.equal(marineFloraBasinCode({ latitude: 2.19, longitude: 102.25 }), 1, 'Malacca -> Indo-Pacific (1)');
  assert.equal(marineFloraBasinCode({ latitude: -12.06, longitude: -77.15 }), 2, 'Callao -> Eastern Pacific (2)');
  assert.equal(marineFloraBasinCode({ latitude: 45.43, longitude: 12.34 }), 3, 'Venice -> Mediterranean (3)');

  assert.equal(marineFaunaBasinCode({ latitude: 15.49, longitude: 73.83 }), 1, 'Goa fauna -> Indo-Pacific (1)');
  assert.equal(marineFaunaBasinCode({ latitude: 23.14, longitude: -82.35 }), 0, 'Havana fauna -> Atlantic/Caribbean (0)');

  const floraWgsl = readSrc('js/wgsl/marine-flora.js');
  assert.match(floraWgsl, /isIndoPacific[\s\S]*isPacific/, 'marine-flora WGSL gates Indo-Pacific coral and Pacific kelp');
  const faunaWgsl = readSrc('js/wgsl/marine-fauna.js');
  assert.match(faunaWgsl, /faunaCfg\.biome\.w/, 'marine-fauna WGSL reads basin code from faunaCfg.biome.w for Tridacna gating');
});

test('ocean winds cover Malacca monsoon reversal, Harmattan, and Med winds; Southern Hemisphere stars and boreal grass work', () => {
  const summerMalacca = prevailingWind(2.19, 102.25, Date.UTC(1550, 6, 15));
  const winterMalacca = prevailingWind(2.19, 102.25, Date.UTC(1550, 0, 15));
  // Summer monsoon comes from SW (~160-260 deg); winter monsoon comes from NE (~0-90 deg).
  assert.ok(summerMalacca.fromBearing > 160 && summerMalacca.fromBearing < 260, `Malacca July monsoon should blow from SW (got ${summerMalacca.fromBearing.toFixed(1)}°)`);
  assert.ok(winterMalacca.fromBearing < 90 || winterMalacca.fromBearing > 350, `Malacca January monsoon should blow from NE (got ${winterMalacca.fromBearing.toFixed(1)}°)`);

  const harmattan = prevailingWind(14.7, -17.4, Date.UTC(1550, 0, 15));
  assert.ok(harmattan.fromBearing > 20 && harmattan.fromBearing < 95 && harmattan.speed > 5, `Dakar winter Harmattan blows ENE/NE (got ${harmattan.fromBearing.toFixed(1)}°, ${harmattan.speed.toFixed(1)} m/s)`);

  assert.equal(ACRUX_TUPLE[1], 'Acrux');
  assert.equal(CANOPUS_TUPLE[1], 'Canopus');

  // Southern Hemisphere night sky (Cape Town, April 15 22:00 UTC) should sight Southern Cross and Canopus above horizon.
  const southState = computeAstronomy(new Date(Date.UTC(1550, 3, 15, 22, 0)), { latitude: -33.92, longitude: 18.42, height: 1.7 });
  const sight = celestialNavigationSight(southState);
  assert.ok(sight.crux && sight.crux.geometricAltitude > 15, `Southern Cross (Acrux) visible from Cape Town (got ${sight.crux?.geometricAltitude})`);
  assert.ok(sight.canopus && sight.canopus.geometricAltitude > 0, `Canopus visible from Cape Town (got ${sight.canopus?.geometricAltitude})`);

  const borealPacked = packMeadowSward('boreal', 150);
  const borealFloats = new Float32Array(borealPacked.data);
  assert.ok(borealPacked.season && borealFloats.length > 0 && borealFloats.every(Number.isFinite));

  const animalSrc = readSrc('js/animal-scene.js');
  const roughMatch = animalSrc.match(/const LIVESTOCK_FALLBACK_ROUGH\s*=\s*\[([^\]]+)\]/);
  assert.ok(roughMatch, 'LIVESTOCK_FALLBACK_ROUGH defined');
  assert.equal(roughMatch[1].split(',').length, 13, 'LIVESTOCK_FALLBACK_ROUGH has 13 entries matching all detail textures');
});

// ---- 4. Musculoskeletal Multi-Skill Routing, WGSL & Continuum Hooks ----

test('musculoskeletal WGSL invSz fix, GPU pose slack, CPU IK bypass, and multi-skill/fort hooks are wired', () => {
  const crewSolveWgsl = readSrc('js/wgsl/crew-solve.js');
  assert.match(crewSolveWgsl, /let rawInvSz = ops\[k \+ 1u\]\.a\.x;[\s\S]*let invSz = select\([\s\S]*k \+= 2u;/, 'musculoPose reads invSz from second op word and advances k += 2u');

  const crewPhysSrc = readSrc('js/crew-physics.js');
  assert.match(crewPhysSrc, /CREW_SOLVE_OP\.musculoPose,[\s\S]*1 \/ \(sc\[2\] \|\| 1\)/, 'crew-physics passes invSz as 8th arg of musculoPose');

  const crewSolveSrc = readSrc('js/crew-solve.js');
  assert.match(crewSolveSrc, /const musculoOwnsPose = Boolean\(s\?\.torqueCtrl\?\.isMusculo && s\.torqueCtrl\.ready\)/, 'crew-solve skips redundant CPU poseCrewWork when musculo owns pose');

  const crewContWgsl = readSrc('js/wgsl/crew-continuum.js');
  assert.match(crewContWgsl, /let dynPoseSlack=[\s\S]*crewStandAxes\[2\]=vec4f\(pNeck,dynPoseSlack\)[\s\S]*let slack=[^\n]*\+crewStandAxes\[2\]\.w\+/, 'crew-continuum adds GPU-measured pose slack to cluster error bound');

  const crewSrc = readSrc('js/crew.js');
  assert.match(crewSrc, /function resolveDeckhandMusculoAction\(/, 'crew.js routes multi-skill deckhand actions');
  assert.match(crewSrc, /extra\.tillerHelm\s*=/, 'helmsmen route into tiller skill');
  assert.match(crewSrc, /extra\.haulTension\s*=/, 'hauling hands route into haul skill');
  assert.match(crewSrc, /extra\.swordPose\s*=/, 'boarding hands route into sword skill');
  assert.match(crewSrc, /extra\.braceMode\s*=\s*1/, 'heavy roll/fire routes into brace skill');
  assert.match(crewSrc, /function releaseFortMusculo\(\)/, 'fort soldiers release leased musculo slots on syncPort and destroy');
  assert.match(crewSrc, /reserveSlots:\s*24/, 'fort soldiers reserve 24 slots for Captain/Mate/deck crew');

  const fpSrc = readSrc('js/player-first-person-physics.js');
  assert.match(fpSrc, /getGlobalMusculoRuntime/, 'player-first-person-physics fetches global musculo runtime for deck sensors');
  assert.match(fpSrc, /tillerHelm:/, 'player deck physics passes tillerHelm near helm');
  assert.match(fpSrc, /braceMode:\s*1/, 'player deck physics passes braceMode under heavy roll/blast');
});

// ---- 5. Wave 2: Global Naval Heraldry, Regional Voices & Open-Ocean Encounters ----

test('Wave 2: 6-bit WGSL ship heraldry codes 13..19, regional crowns, non-Atlantic tongues, and open-ocean encounter hulls', () => {
  assert.equal(VESSEL_COLOURS_PENNANT, 64, '6-bit naval flag channel reserves codes 0..63');
  const wgsl = readSrc('js/wgsl/ship-colours.js');
  for (const code of [13, 14, 15, 16, 17, 18, 19]) {
    assert.match(wgsl, new RegExp(`code == ${code}\\b`), `WGSL vesselColoursPattern renders distinct regional banner code ${code}`);
  }

  assert.equal(SHIP_COLORS.venice.code, 13);
  assert.equal(SHIP_COLORS.ottoman.code, 14);
  assert.equal(SHIP_COLORS.barbary.code, 15);
  assert.equal(SHIP_COLORS['arab-dhow'].code, 16);
  assert.equal(SHIP_COLORS.gujarat.code, 17);
  assert.equal(SHIP_COLORS.ming.code, 18);
  assert.equal(SHIP_COLORS.japan.code, 19);

  for (const crown of ['ottoman', 'barbary', 'morocco', 'oman', 'swahili', 'gujarat', 'malabar', 'aceh', 'ming', 'japan']) {
    assert.ok(CROWN_SHIP_COLORS[crown], `CROWN_SHIP_COLORS maps ${crown}`);
  }

  for (const [colors, wantTongue] of [
    ['swahili', 'swahili'],
    ['malabar', 'malabar'],
    ['aceh', 'malay'],
    ['ming', 'mandarin'],
    ['japan', 'japanese'],
  ]) {
    const resolved = resolveShipTongueAndPort({ colors }, {});
    assert.equal(resolved.tongue, wantTongue, `${colors} resolves to tongue ${wantTongue}`);
    const fire = resolveCommandVoiceSpec('enemy-fire', {}, { boat: { colors } });
    assert.ok(fire?.text && !/Loose the guns|Give fire/i.test(fire.text), `${colors} battle call uses native tongue (got ${fire?.text})`);
  }

  const archIds = new Set(ENCOUNTER_ARCHETYPES.map((a) => a.id));
  for (const id of ['venetian-galley', 'ottoman-galley', 'barbary-xebec', 'arab-swahili-dhow', 'malabar-monsoon-merchant', 'east-asian-junk']) {
    assert.ok(archIds.has(id), `ENCOUNTER_ARCHETYPES includes ${id}`);
  }
  const byId = Object.fromEntries(ENCOUNTER_ARCHETYPES.map((a) => [a.id, a]));
  assert.equal(byId['arab-swahili-dhow'].modelId, 'arab-dhow');
  assert.equal(byId['barbary-xebec'].modelId, 'ottoman-xebec');
  assert.equal(byId['ottoman-galley'].modelId, 'ottoman-xebec');
  assert.equal(byId['east-asian-junk'].modelId, 'asian-junk');
  const mainSrc = readSrc('js/main.js');
  assert.match(mainSrc, /const swapEncounterVesselModel\s*=/, 'js/main.js dynamically swaps open-ocean encounter 3D hulls');

  // Deterministic sweep across non-Atlantic waters verifies regional archetypes are actually selected.
  const samplePool = (lat, lon) => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const a = pickEncounterArchetype(lat, lon, () => (i + 0.37) / 40, 1550);
      seen.add(a.id);
    }
    return seen;
  };
  const medPool = samplePool(36.5, 16.0);
  assert.ok(medPool.has('ottoman-galley') || medPool.has('venetian-galley') || medPool.has('barbary-xebec'),
    `Mediterranean yields Med/Ottoman/Venetian sails (got ${[...medPool].join(', ')})`);
  const arabianPool = samplePool(16.0, 62.0);
  assert.ok(arabianPool.has('arab-swahili-dhow') || arabianPool.has('malabar-monsoon-merchant'),
    `Arabian Sea yields Arab/Malabar craft (got ${[...arabianPool].join(', ')})`);
  const chinaPool = samplePool(18.0, 114.0);
  assert.ok(chinaPool.has('east-asian-junk'),
    `South China Sea yields East Asian junk (got ${[...chinaPool].join(', ')})`);
});

// ---- 6. Wave 2: Global Elsewhere Ports, Markets, Patrols, Forts & Demographics ----

test('Wave 2: 10 new Elsewhere ports are wired across geography, trade markets, patrols, forts, and demographics', () => {
  const newPortIds = [
    'algiers', 'alexandria', 'istanbul', 'goree', 'elmina',
    'kilwa', 'mombasa', 'hormuz', 'calicut', 'macau',
  ];
  for (const id of newPortIds) {
    const port = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === id);
    assert.ok(port, `HISTORICAL_COLONIAL_PORTS contains ${id}`);
    const reg = marketRegion(NEW_WORLD_ERA, port);
    assert.ok(reg, `${id} resolves to market region (got ${reg})`);
    assert.ok(FORT_RECORDS[id]?.forts?.length > 0, `FORT_RECORDS covers ${id}`);
    const patrol = computeCorsairPatrolZone(port, `seed-${id}`);
    assert.ok(patrol?.patrolLabel && patrol?.warrantShipName, `computeCorsairPatrolZone works for ${id}`);
  }

  assert.equal(marketRegion(NEW_WORLD_ERA, HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'algiers')), 'maghreb');
  assert.equal(marketRegion(NEW_WORLD_ERA, HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'istanbul')), 'med-east');
  assert.equal(marketRegion(NEW_WORLD_ERA, HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'calicut')), 'india');
  assert.equal(marketRegion(NEW_WORLD_ERA, HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'macau')), 'asia');
  assert.equal(africanDescentShareForPort({ id: 'kilwa', latitude: -8.96, longitude: 39.51 }), 0.75);
  assert.equal(africanDescentShareForPort({ id: 'macau', latitude: 22.19, longitude: 113.55 }), 0.03);
});

// ---- 7. Wave 2: Regional Physical 3D Trade Vessels & Ship Continuum ----

test('Wave 2: Arab dhow, Ottoman xebec, and East Asian junk are built physically and baked in ship continuum', () => {
  assert.equal(TRADE_VESSEL_ARCHETYPES, 10);
  assert.equal(regionalVesselStyleFor({ latitude: 15.49, longitude: 73.83 }, { id: 'goa' }), 'indian');
  assert.equal(regionalVesselStyleFor({ latitude: 36.78, longitude: 3.06 }, { id: 'algiers' }), 'med');
  assert.equal(regionalVesselStyleFor({ latitude: 2.19, longitude: 102.25 }, { id: 'malacca' }), 'asia');
  assert.equal(regionalVesselStyleFor({ latitude: 38.71, longitude: -9.14 }, { id: 'lisbon' }), 'atlantic');

  const bodyIds = new Set(SHIP_CONTINUUM_BODIES.map((b) => b.id));
  for (const designId of ['arab-dhow', 'ottoman-xebec', 'asian-junk']) {
    assert.ok(ADDITIONAL_DESIGNS[designId], `ADDITIONAL_DESIGNS independently lofts ${designId}`);
    const pBody = `player-${designId}`;
    assert.ok(bodyIds.has(pBody), `SHIP_CONTINUUM_BODIES registers playable ${pBody}`);
    for (const rel of Object.values(SHIP_CONTINUUM_ASSETS[pBody])) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Baked playable ship continuum file exists: ${rel}`);
    }
  }
  for (const [archIdx, bodyId] of [[7, 'trade-arab-dhow'], [8, 'trade-ottoman-xebec'], [9, 'trade-asian-junk']]) {
    assert.ok(bodyIds.has(bodyId), `SHIP_CONTINUUM_BODIES registers ${bodyId}`);
    const asset = SHIP_CONTINUUM_ASSETS[bodyId];
    assert.ok(asset?.['manifest.json'] && asset?.['body.bin.gz'] && asset?.['vertices.bin.gz'] && asset?.['shards.bin.gz'],
      `SHIP_CONTINUUM_ASSETS registers all 4 streams for ${bodyId}`);
    for (const rel of Object.values(asset)) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Baked ship continuum file exists: ${rel}`);
    }

    const arch = getTradeVesselArchetype(archIdx);
    assert.ok(arch.indices.length / 3 > 40_000, `${bodyId} is a rich physical 3D mesh (${arch.indices.length / 3} tris)`);
    assert.ok(arch.fracture?.shardCount >= 200, `${bodyId} has physical fracture shards (${arch.fracture?.shardCount})`);
  }
});

// ---- 8. Wave 2: Regional Physical 3D Architecture, Vernacular Streetscapes & City Continuum ----

test('Wave 2: 10 regional Cairn types (5 landmarks + 5 vernacular houses), global cities, and city continuum bake', () => {
  const templates = [
    'ottoman_domed_mosque',
    'med_oriental_caravanserai',
    'venetian_palazzo_loggia',
    'indo_portuguese_basilica',
    'japanese_tenshu_machiya',
    'islamic_courtyard_house',
    'islamic_badgir_house',
    'venetian_townhouse',
    'monsoon_veranda_house',
    'machiya_townhouse',
  ];
  for (const t of templates) {
    assert.ok(CAIRN_ARCHITECTURAL_TEMPLATES[t], `CAIRN_ARCHITECTURAL_TEMPLATES defines ${t}`);
  }

  const newTypes = [
    'MOSQUE_MINARET',
    'CARAVANSERAI',
    'VENETIAN_PALAZZO',
    'INDO_PORTUGUESE_BASILICA',
    'JAPANESE_MACHIYA_KEEP',
    'ISLAMIC_COURTYARD_HOUSE',
    'ISLAMIC_BADGIR_HOUSE',
    'VENETIAN_TOWNHOUSE',
    'MONSOON_VERANDA_HOUSE',
    'MACHIYA_TOWNHOUSE',
  ];
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/city-continuum/manifest.json'), 'utf8'));
  assert.equal(manifest.types.length, CITY_BUILDING_TYPES.length, 'city continuum manifest count matches CITY_BUILDING_TYPES');

  for (const name of newTypes) {
    const id = CITY_TYPE[name];
    assert.ok(Number.isInteger(id), `CITY_TYPE registers ${name}`);
    const entry = manifest.types[id];
    assert.ok(entry && entry.id === id, `city-continuum manifest includes baked entry at id ${id} for ${name}`);
    assert.equal(entry.name, CITY_BUILDING_TYPES[id].name, `manifest entry ${id} matches ${name} title`);
    assert.ok(entry.sourceTriangles > 0 && entry.clusters?.count > 0 && entry.chain?.steps > 0,
      `baked ${name} has clusters (${entry.clusters?.count}) and collapse chain (${entry.chain?.steps})`);
  }

  assert.equal(GLOBAL_HISTORIC_CITIES.length, 12, 'GLOBAL_HISTORIC_CITIES registers all 12 global maritime cities (including Cape Town)');
  assert.ok(boardTownHeld({ latitude: 41.01, longitude: 28.98, year: 1550 }), 'Istanbul resolves in boardTownHeld');
  assert.ok(boardTownHeld({ latitude: 45.43, longitude: 12.34, year: 1550 }), 'Venice resolves in boardTownHeld');
  assert.ok(boardTownHeld({ latitude: 27.06, longitude: 56.46, year: 1550 }), 'Hormuz resolves in boardTownHeld');
  assert.equal(regionalArchitectureStyleFor('istanbul'), 'islamic');
  assert.equal(regionalArchitectureStyleFor('venice'), 'venetian');
  assert.equal(regionalArchitectureStyleFor('goa'), 'monsoon');
  assert.equal(regionalArchitectureStyleFor('nagasaki'), 'east-asian');
  assert.equal(regionalArchitectureStyleFor('lisbon'), 'european');

  for (const portId of ['istanbul', 'algiers', 'alexandria', 'hormuz', 'kilwa', 'mombasa', 'calicut', 'goa', 'malacca', 'venice', 'nagasaki', 'macau']) {
    assert.ok(PLACE_LANDMARKS[portId]?.length > 0, `PLACE_LANDMARKS sites regional architecture in ${portId}`);
  }
});

test('Full quality: regional townsfolk palettes, GPU woven textile trims, and 48-locus regional founding genomes', () => {
  for (const [id, wantCulture, wantWeave] of [
    ['lisbon', 'european', 0],
    ['istanbul', 'ottoman', 1],
    ['hormuz', 'hormuz', 1],
    ['kilwa', 'swahili', 2],
    ['goa', 'indian', 3],
    ['malacca', 'malay', 3],
    ['nagasaki', 'east-asian', 4],
    ['venice', 'venetian', 5],
  ]) {
    const port = { id, regionId: id, name: id };
    assert.equal(regionalCultureForPort(port), wantCulture);
    assert.equal(regionalWeaveCodeForCulture(wantCulture), wantWeave);
    let s = 123;
    const rng = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    const looks = townLooks(rng, false, null, port);
    assert.equal(looks[7], wantWeave, `${id} packs weave code ${wantWeave} in look.trousers.w`);
  }
  const crewWgsl = readSrc('js/wgsl/crew-continuum.js');
  assert.match(crewWgsl, /fn crewRegionalTextileWeave\(/, 'crew-continuum WGSL renders regional woven sashes/trims');
  for (const pool of ['mediterranean_levantine', 'south_asian_monsoon', 'east_asian_maritime']) {
    assert.ok(ANCESTRY_ALLELE_POOLS[pool], `ANCESTRY_ALLELE_POOLS defines ${pool}`);
    const pheno = expressHumanPhenotype(sampleFounderHumanGenome(pool, 1550, { sexXY: true, personId: 5 }), { ageYears: 28 });
    assert.ok(pheno.skinRGB.every(Number.isFinite) && pheno.hairRGB.every(Number.isFinite));
  }
});

// ---- 9. Wave 2: Biogeographic Wildlife Ecology & Tropical GPU Fauna ----

test('Wave 2: wildlife ecology gates oceanic islands, deserts, tropical fauna coats/plumage, and keeps temperate Lisbon intact', () => {
  const synthBoard = {
    seed: 1550,
    span: 2000,
    arches: ['house', 'dovecote', 'wharf'],
    places: [{ name: 'Harbor Seat', x: 0, z: 0, harbour: true, squares: [{ x: 20, z: 10, kind: 'market' }] }],
    buildings: {
      count: 2,
      stand: [120, -80, 0, 6, 6, 7, -60, 140, 0, 7, 30, 1.2],
      kinds: [0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0],
    },
    fields: [
      { state: WILDLIFE_FIELD_STATE.WOOD, x: 300, z: 200, points: [100, 0, 500, 0, 500, 400, 100, 400] },
      { state: WILDLIFE_FIELD_STATE.SCRUB, x: -300, z: -200, points: [-500, -400, -100, -400, -100, 0, -500, 0] },
    ],
  };

  // Oceanic volcanic islands & hyper-arid deserts spawn 0 deer.
  const saba = buildWildlifeFromBoard({
    board: synthBoard,
    port: { id: 'saba', latitude: 17.64, longitude: -63.24, coastalArchetype: 'volcanic-island' },
  });
  assert.equal(saba.ecology.biome.realm, 'tropical-island');
  assert.equal(saba.ecology.counts.deer, 0, 'Saba volcanic island spawns 0 deer');
  assert.ok(saba.ecology.counts.gull >= 6, 'Saba keeps abundant coastal seabirds');

  const funchal = buildWildlifeFromBoard({
    board: synthBoard,
    port: { id: 'funchal', latitude: 32.64, longitude: -16.91 },
  });
  assert.equal(funchal.ecology.counts.deer, 0, 'Madeira (Funchal) oceanic island spawns 0 deer');

  const callao = buildWildlifeFromBoard({
    board: synthBoard,
    port: { id: 'callao', latitude: -12.06, longitude: -77.15 },
  });
  assert.equal(callao.ecology.biome.realm, 'desert');
  assert.equal(callao.ecology.counts.deer, 0, 'Callao Peruvian desert spawns 0 deer');

  // Tropical mainland spawns compact spotted chital/brocket deer (coatSeed >= 2.0) and tropical-flagged birds (mode bit 3).
  const goa = buildWildlifeFromBoard({
    board: synthBoard,
    port: { id: 'goa', latitude: 15.49, longitude: 73.83, hasColonialPort: true },
  });
  assert.equal(goa.ecology.biome.realm, 'tropical');
  assert.equal(goa.ecology.biome.isTropical, true);
  assert.ok(goa.ecology.counts.deer > 0, 'Goa mainland woodland spawns tropical deer');
  for (let i = 0; i < goa.deer.length; i += WILDLIFE_GROUND_SEED_FLOATS) {
    assert.ok(goa.deer[i + 4] >= 2.0, `Goa tropical deer coatSeed >= 2.0 (got ${goa.deer[i + 4]})`);
    assert.ok(goa.deer[i + 5] < 0.92, `Goa tropical deer uses compact scale (got ${goa.deer[i + 5]})`);
  }
  for (let i = 0; i < goa.pigeons.length; i += WILDLIFE_BIRD_SEED_FLOATS) {
    assert.ok((Math.floor(goa.pigeons[i + 7]) & 8) !== 0, 'Goa tropical doves carry tropical mode bit 3');
  }
  for (let i = 0; i < goa.gulls.length; i += WILDLIFE_BIRD_SEED_FLOATS) {
    assert.ok((Math.floor(goa.gulls[i + 7]) & 8) !== 0, 'Goa tropical seabirds carry tropical mode bit 3');
  }

  // Pre-contact Indigenous settlements dampen Old World rock-pigeon density.
  const indProfile = wildlifeBiomeProfileFor(
    { latitude: 18.5, longitude: -72.3 },
    { id: 'xaragua', latitude: 18.5, longitude: -72.3, hasIndigenousSettlement: true, hasColonialPort: false },
    { places: [{ earthen: true }] },
  );
  assert.ok(indProfile.pigeonMul <= 0.35, `Pre-contact Indigenous pigeonMul <= 0.35 (got ${indProfile.pigeonMul})`);

  // Temperate Lisbon retains all 1.0 multipliers and non-tropical coats.
  const lisbonProfile = wildlifeBiomeProfileFor({ id: 'lisbon', latitude: 38.71, longitude: -9.14 });
  assert.equal(lisbonProfile.realm, 'temperate');
  assert.equal(lisbonProfile.deerMul, 1.0);
  assert.equal(lisbonProfile.isTropical, false);

  const herdsWgsl = readSrc('js/wgsl/herds.js');
  assert.match(herdsWgsl, /\(modeBits & 8u\) != 0u/, 'WGSL herds passes bird tropical mode bit 3 into bCoatSeed');
  assert.match(herdsWgsl, /chitalTint[\s\S]*tropDove/, 'WGSL livestockCoatAlbedo shades tropical chital deer and forest doves');

  // Sculpted Tripo HD regional wildlife species (camel=15, parrot=16, pelican=17) in Animal Continuum & biogeographic spawning:
  assert.equal(ANIMAL_CONTINUUM_TYPES.length, 18);
  assert.equal(ANIMAL_TYPE.camel, 15);
  assert.equal(ANIMAL_TYPE.parrot, 16);
  assert.equal(ANIMAL_TYPE.pelican, 17);
  assert.equal(LIVESTOCK_TEXTURE_ASSETS.length, 13);
  assert.equal(LIVESTOCK_DETAIL_ASSETS.length, 13);
  const gameMeshes = getWildlifeGameMeshes({ reload: true });
  assert.equal(gameMeshes.length, 7, 'game-1550.bin holds all 7 sculpted wildlife species');

  const speciesIds = {
    deer: ANIMAL_TYPE.deer, rabbit: ANIMAL_TYPE.rabbit, pigeon: ANIMAL_TYPE.pigeon, gull: ANIMAL_TYPE.gull,
    camel: ANIMAL_TYPE.camel, parrot: ANIMAL_TYPE.parrot, pelican: ANIMAL_TYPE.pelican,
  };
  const hormuz = buildWildlifeFromBoard({ board: synthBoard, port: { id: 'hormuz', latitude: 27.06, longitude: 56.46 }, speciesIds });
  assert.ok((hormuz.ecology.counts.camel ?? 0) >= 3, `Hormuz spawns sculpted dromedary camels (got ${hormuz.ecology.counts.camel})`);
  assert.ok((hormuz.ecology.counts.pelican ?? 0) >= 4, `Hormuz spawns coastal pelicans (got ${hormuz.ecology.counts.pelican})`);
  assert.equal(hormuz.ecology.counts.parrot ?? 0, 0, 'Hormuz desert spawns 0 tropical parrots');

  const callaoWild = buildWildlifeFromBoard({ board: synthBoard, port: { id: 'callao', latitude: -12.06, longitude: -77.15 }, speciesIds });
  assert.equal(callaoWild.ecology.counts.camel ?? 0, 0, 'Peruvian Callao spawns 0 Old World camels');
  assert.ok((callaoWild.ecology.counts.pelican ?? 0) >= 4, 'Peruvian Callao spawns Humboldt brown pelicans');

  const goaWild = buildWildlifeFromBoard({ board: synthBoard, port: { id: 'goa', latitude: 15.49, longitude: 73.83, hasColonialPort: true }, speciesIds });
  assert.ok((goaWild.ecology.counts.parrot ?? 0) >= 6, `Goa spawns tropical parrots (got ${goaWild.ecology.counts.parrot})`);
  assert.ok((goaWild.ecology.counts.pelican ?? 0) >= 4, `Goa spawns coastal pelicans (got ${goaWild.ecology.counts.pelican})`);

  const lisbonWild = buildWildlifeFromBoard({ board: synthBoard, port: { id: 'lisbon', latitude: 38.71, longitude: -9.14 }, speciesIds });
  assert.equal(lisbonWild.ecology.counts.camel ?? 0, 0, 'Lisbon spawns 0 camels');
  assert.equal(lisbonWild.ecology.counts.parrot ?? 0, 0, 'Lisbon spawns 0 parrots');
  assert.equal(lisbonWild.ecology.counts.pelican ?? 0, 0, 'Lisbon spawns 0 pelicans');
});

// ---- 10. Polish Pass: Desert Biome, Curved Junk Lugsails, Anti-Wall-Clipping & Regional PBR ----

test('Polish: desert/arid biome sward, sparse cover, crop suppression, and WGSL sand ripples', () => {
  assert.ok(MEADOW_SWARDS.desert, 'MEADOW_SWARDS defines desert sward');
  const desertPacked = packMeadowSward('desert', 160);
  const desertFloats = new Float32Array(desertPacked.data);
  assert.ok(desertPacked.season && desertFloats.length > 0 && desertFloats.every(Number.isFinite));

  const hormuzClimate = meadowClimateProfile('desert', {
    latitude: 27.06, longitude: 56.46, climate: 'desert', koppenCode: 'BWh', annualPrecipMm: 120,
  }, 27.06);
  assert.equal(hormuzClimate.desert, true, 'Hormuz classifies as desert climate');
  assert.equal(hormuzClimate.hyperArid, true, 'Hormuz classifies as hyper-arid');

  const desertSeason = meadowSeasonMetrics('desert', 160, {
    latitude: 27.06, longitude: 56.46, climate: 'desert', koppenCode: 'BWh', annualPrecipMm: 120,
  }, 27.06);
  assert.equal(desertSeason.roles[0].thatchStrength, 0.0, 'desert sward has zero European thatch blanket');
  assert.ok(desertSeason.roles[0].densityScale < 0.35, `desert grass density stays sparse (got ${desertSeason.roles[0].densityScale})`);

  // buildMeadowCoverMap with arid=1 leaves >65% of open desert sand bare of grass blades.
  const n = 32;
  const heights = new Float32Array(n * n).fill(10);
  const terrainTex = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    terrainTex[i * 4] = 195; terrainTex[i * 4 + 1] = 165; terrainTex[i * 4 + 2] = 112; terrainTex[i * 4 + 3] = 255;
  }
  const cover = buildMeadowCoverMap(heights, terrainTex, n, 200, { arid: 1.0, seed: 42 });
  let bare = 0;
  for (let i = 0; i < cover.length; i++) if (cover[i] === 0) bare++;
  assert.ok(bare / cover.length > 0.65, `hyper-arid cover map leaves >65% sand bare (got ${(100 * bare / cover.length).toFixed(1)}%)`);

  // Hyper-arid crops suppress European grain/vineyard furlongs while preserving irrigated gardens.
  const sq = (x0, z0, x1, z1) => new Float64Array([x0, z0, x1, z0, x1, z1, x0, z1]);
  const idx = new Uint16Array(32 * 32);
  for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) idx[z * 32 + x] = x < 16 ? 1 : 2;
  const synthFieldBoard = {
    size: 32, span: 256, origin: { x: 0, z: 0 }, index: idx,
    uses: [
      { kind: OLD_WORLD_LAND.CORN, wild: false, heading: 0 },
      { kind: OLD_WORLD_LAND.GARDEN, wild: false, heading: 0 },
    ],
    figures: [sq(-100, -40, -10, 40), sq(10, -40, 100, 40)],
  };
  const region = { x: 0, z: 0, span: 256 };
  const tempMap = bakeMeadowGroundFields({ region, board: synthFieldBoard, size: 64, arid: false });
  const aridMap = bakeMeadowGroundFields({ region, board: synthFieldBoard, size: 64, arid: true });
  let tempWheat = 0, aridWheat = 0, aridGarden = 0;
  for (let i = 0; i < tempMap.length; i += 4) {
    const tc = tempMap[i] & 0x0f, ac = aridMap[i] & 0x0f;
    if (tc === MEADOW_GROUND.WHEAT || tc === MEADOW_GROUND.BARLEY || tc === MEADOW_GROUND.RYE) tempWheat++;
    if (ac === MEADOW_GROUND.WHEAT || ac === MEADOW_GROUND.BARLEY || ac === MEADOW_GROUND.RYE) aridWheat++;
    if (ac === MEADOW_GROUND.GARDEN) aridGarden++;
  }
  assert.ok(tempWheat > 0, 'temperate board bakes grain furlongs');
  assert.equal(aridWheat, 0, 'hyper-arid desert board suppresses open-desert grain furlongs');
  assert.ok(aridGarden > 0, 'hyper-arid desert board preserves irrigated oasis gardens');

  const terrainWgsl = readSrc('js/wgsl/terrain.js');
  assert.match(terrainWgsl, /aridSand/, 'terrain WGSL suppresses lush turf and adds desert sand ripples');
  const oldWorldSrc = readSrc('js/old-world.js');
  assert.match(oldWorldSrc, /const isTropical = !isHyperArid &&/, 'old-world.js never misclassifies hyper-arid Hormuz as tropical');
});

test('Polish: asian-junk uses curved bamboo-battened balanced lugsails with CPU-GPU parity and wind-filled trade poses', () => {
  const junk = ADDITIONAL_DESIGNS['asian-junk'];
  const junkSails = (junk?.surfaces ?? []).filter((s) => s.kind === 'gaff' || s.kind === 'square' || s.kind === 'lateen');
  assert.equal(junkSails.length, 3, 'asian-junk defines 3 lugsails (fore, main, mizzen)');
  for (const s of junkSails) {
    assert.equal(s.kind, 'gaff', `${s.id} is a balanced fore-and-aft lugsail (gaff), not a flat square`);
    assert.ok((s.leechRoach ?? 0) >= 0.14, `${s.id} has curved convex aft leechRoach (got ${s.leechRoach})`);
    assert.ok((s.battens ?? 0) >= 4, `${s.id} carries >=4 bamboo battens (got ${s.battens})`);
  }
  const rigWgsl = readSrc('js/wgsl/rig-surfaces.js');
  assert.match(rigWgsl, /let roach=surface\.contact\.z;/, 'rig-surfaces WGSL unpacks leechRoach');
  assert.match(rigWgsl, /let ribs=surface\.contact\.w;/, 'rig-surfaces WGSL unpacks battenCount');
  const tvSrc = readSrc('js/trade-vessels.js');
  assert.match(tvSrc, /spec\.modelId === 'asian-junk' \|\| spec\.modelId === 'arab-dhow' \|\| spec\.modelId === 'ottoman-xebec'/, 'trade-vessels poses underway regional ships with wind-filled sails');
});

test('Polish: cityTargets.resolveCamera blocks building wall-clipping while keeping open Caravanserai courtyard passable', () => {
  const typed = new Float32Array(2 * CITY_TYPED_FLOATS);
  // Building 0: closed Venetian townhouse at (0, 0, 0)
  typed[0] = 0; typed[1] = 0; typed[2] = 0; typed[3] = 0;
  // Building 1: open-courtyard Caravanserai at (60, 0, 0)
  typed[CITY_TYPED_FLOATS] = 60; typed[CITY_TYPED_FLOATS + 1] = 0; typed[CITY_TYPED_FLOATS + 2] = 0; typed[CITY_TYPED_FLOATS + 3] = 0;
  const typedTypes = new Uint16Array([CITY_TYPE.VENETIAN_TOWNHOUSE, CITY_TYPE.CARAVANSERAI]);
  const targets = createCityTargets({
    city: { typed, typedTypes, typedCount: 2 },
    types: (id) => compileCityBuildingType(id, buildCityTypeGeometry),
    port: { instances: [] },
  });

  // 1) Camera trying to clip horizontally into the closed Venetian townhouse interior is pushed cleanly outside!
  const hitWall = targets.resolveCamera(0, 3.0, -2.0, 0, 3.0, -10.0, 0.72);
  assert.equal(hitWall.hit, true, 'camera inside closed house wall is clamped out');
  assert.ok(hitWall.z <= -5.5 - 0.5, `camera pushed cleanly outside north facade (got z=${hitWall.z.toFixed(2)})`);

  // 2) Camera descending from above glides over the roofline instead of clipping into the attic.
  const hitRoof = targets.resolveCamera(0, 13.8, 0, 0, 15.6, 0, 0.72);
  assert.equal(hitRoof.hit, true, 'camera descending into roof is lifted above roof');
  assert.ok(hitRoof.y >= 14.8, `camera glides above roof top (got y=${hitRoof.y.toFixed(2)})`);

  // 3) Camera inside the open Caravanserai central courtyard (60, 2.5, 0) is NOT blocked!
  const inCourt = targets.resolveCamera(60, 2.5, 0, 60, 2.5, -15.0, 0.72);
  assert.equal(inCourt.hit, false, 'open Caravanserai central courtyard remains flyable/walkable');
  // ...while clipping into the Caravanserai west wing wall (50, 3.0, 0) IS blocked!
  const inWing = targets.resolveCamera(50, 3.0, 0, 44, 3.0, 0, 0.72);
  assert.equal(inWing.hit, true, 'solid Caravanserai perimeter wing still blocks wall-clipping');
});

test('Polish: regional Cairn templates compile authentic glazed windows and sub-material PBR tags with zero extra textures', () => {
  const expectedTags = [
    ['ottoman_domed_mosque', [[11, 1], [11, 2], [11, 3], [14, 0], [18, 1]]],
    ['med_oriental_caravanserai', [[11, 2], [11, 3], [14, 0], [18, 1]]],
    ['venetian_palazzo_loggia', [[11, 3], [12, 1], [14, 0], [18, 1]]],
    ['indo_portuguese_basilica', [[11, 3], [14, 0], [18, 1]]],
    ['japanese_tenshu_machiya', [[11, 4], [12, 2], [13, 1], [14, 0], [18, 1]]],
  ];
  const typeMap = {
    ottoman_domed_mosque: CITY_TYPE.MOSQUE_MINARET,
    med_oriental_caravanserai: CITY_TYPE.CARAVANSERAI,
    venetian_palazzo_loggia: CITY_TYPE.VENETIAN_PALAZZO,
    indo_portuguese_basilica: CITY_TYPE.INDO_PORTUGUESE_BASILICA,
    japanese_tenshu_machiya: CITY_TYPE.JAPANESE_MACHIYA_KEEP,
  };
  for (const [name, wantPairs] of expectedTags) {
    const built = compileCityBuildingType(typeMap[name], buildCityTypeGeometry);
    const seen = new Set();
    for (let i = 0; i < built.vertices.length; i += 8) {
      const k = Math.floor(built.vertices[i + 6] + 0.01);
      const sub = Math.floor(built.vertices[i + 7]);
      seen.add(`${k}:${sub}`);
    }
    for (const [k, sub] of wantPairs) {
      assert.ok(seen.has(`${k}:${sub}`), `${name} compiles material kind=${k} sub=${sub} (found ${[...seen].sort().join(', ')})`);
    }
  }
  const terrainWgsl = readSrc('js/wgsl/terrain.js');
  assert.match(terrainWgsl, /iznik_tile[\s\S]*kawaraSlate/, 'terrain WGSL shades Iznik ceramic tilework and smoked-charcoal kawara pantiles');
  const ccWgsl = readSrc('js/wgsl/city-continuum.js');
  assert.match(ccWgsl, /let sub=floor\(max\(kind\.y-0\.02,0\.0\)\);/, 'city-continuum decodes regional sub-material tags');
});

test('Polish: procedural asymmetric desert dune swells, bedrock outcrops, GPU sand drift, and biome-aware desert audio', () => {
  const n = 65;
  const region = { x: 0, z: 0, span: 2048, size: n, latitude: 27.095, longitude: 56.455, vegetationSeed: 1550 };
  const port = { center: { x: 0, z: 0 }, clearRadius: 160 };
  const baseH = new Float32Array(n * n).fill(36.0);
  // Carve water along z > 800
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (j > 54) baseH[j * n + i] = -5.0;

  // Temperate climate leaves heightfield untouched
  const tempH = baseH.slice();
  assert.equal(applyAridDuneRelief(tempH, region, port, { climate: 'temperate', koppenCode: 'Cfb' }), false);
  assert.deepEqual(tempH, baseH, 'temperate coasts receive zero desert dune relief');

  // Hyper-arid Hormuz climate sculpts dune swells & outcrops inland while preserving water & port core
  const aridH = baseH.slice();
  const hormuzProf = estimateLocalClimateProfile(27.095, 56.455);
  assert.equal(applyAridDuneRelief(aridH, region, port, hormuzProf), true);
  // Water remains untouched
  assert.equal(aridH[60 * n + 32], -5.0, 'seabed stays untouched by desert dune relief');
  // Port center remains flat
  assert.equal(aridH[32 * n + 32], 36.0, 'harbor town center stays flat for buildings and roads');
  // Inland desert shows genuine multi-meter dune swells & outcroppings
  let minInland = Infinity, maxInland = -Infinity;
  for (let j = 6; j < 22; j++) for (let i = 6; i < n - 6; i++) {
    const h = aridH[j * n + i];
    if (h < minInland) minInland = h;
    if (h > maxInland) maxInland = h;
  }
  assert.ok(maxInland - minInland > 6.0, `inland desert develops multi-meter dune swells & outcrops (range ${(maxInland - minInland).toFixed(2)} m)`);

  const terrainWgsl = readSrc('js/wgsl/terrain.js');
  assert.match(terrainWgsl, /slipFace[\s\S]*saltVeil[\s\S]*quartzSparkle/, 'terrain WGSL differentiates dune slip faces, windward ripples, live saltation shimmer, and quartz sparkle');
  const driftWgsl = readSrc('js/wgsl/desert-sand-drift.js');
  assert.match(driftWgsl, /fn sandSampleElevation[\s\S]*fn sandDesertFactor[\s\S]*fn sandRibbonDensity/, 'GPU desert sand-drift compute/render WGSL samples terrain height/albedo and ray-marches wind ribbons');
  const audioSrc = readSrc('js/audio.js');
  assert.match(audioSrc, /const isAridLand=regionClimate==='arid'/, 'audio.js gates shorebirds and layers desert wind on arid land');
});

test('Polish: GPU musculoPose uses physical genome morphology & garment pads (zero geometric arm hack) and guards under-deck helmsmen', () => {
  const solveWgsl = readSrc('js/wgsl/crew-solve.js');
  assert.doesNotMatch(solveWgsl, /wantElbLat|wantHdLat/, 'temporary geometric arm-clearance hack removed from musculoPose in favor of physical per-actor morphology & garment pads');
  const morphWgsl = readSrc('js/wgsl/human-body-morph.js');
  assert.match(morphWgsl, /humanOsteologyMorphPoint[\s\S]*humanSoftTissueMorphPoint[\s\S]*fn musculoMorphBody\b/, 'GPU musculoMorphBody evaluates the shared continuous osteology + soft-tissue morph field');
  const padsJson = JSON.parse(readSrc('assets/crew/human-body/garment-pads.json'));
  assert.ok(Object.keys(padsJson.outfits || {}).length >= 14, 'measured 1550 garment-pads.json covers bare + all 13 dressed rigs');
  const crewSrc = readSrc('js/crew.js');
  assert.match(crewSrc, /Math\.abs\(topY - helmY\) > 0\.45/, 'under-poop-deck helmsmen stay on exact tiller IK instead of snapping to upper deck');
  assert.match(crewSrc, /Math\.abs\(boat\.roll \?\? 0\) > 0\.065/, 'deck crew transition earlier into rolling-deck brace posture');
});

test('Ancient Nile & Great Pyramids of Giza (2550 BCE): terrain, One-Continuum monuments, Tripo HD Sphinx, attire, Nile traffic & scenarios', async () => {
  const { generateProceduralCoastalPack, resolveColonialEra, formatHistoricalYear } = await import('../js/coastal-world.js');
  const { LANDFALL_SCENARIOS, scenarioStageURL } = await import('../js/landfall.js');
  const { regionalCultureForPort } = await import('../js/townsfolk.js');
  const { regionalVesselStyleFor, regionalVesselNamingProfileFor } = await import('../js/trade-vessels.js');

  assert.equal(formatHistoricalYear(-2550), '2550 BCE');
  assert.equal(resolveColonialEra(-2550).id, 'ancient-antiquity');

  const nileScenario = LANDFALL_SCENARIOS.find((s) => s.id === 'ancient-nile-giza-2550bce');
  assert.ok(nileScenario, 'Ancient Nile Giza scenario is registered in LANDFALL_SCENARIOS');
  const nileUrl = scenarioStageURL('http://127.0.0.1:8093/', nileScenario);
  assert.equal(nileUrl.searchParams.get('region'), 'giza-nile');
  assert.equal(nileUrl.searchParams.get('year'), '-2550');
  assert.equal(nileUrl.searchParams.get('ship'), 'lusoria');
  assert.equal(nileUrl.searchParams.get('rowingEffort'), '0.78');

  const pack = generateProceduralCoastalPack('giza-nile', { year: -2550, skipMesh: true });
  assert.equal(pack.region.coastalArchetype, 'river-corridor');
  assert.equal(pack.climateProfile.koppenCode, 'BWh');
  assert.equal(pack.climateProfile.forestPackKind, 'subtropical');
  assert.ok(pack.views.coast.depth >= 6.0, `opening Nile deck view floats in deep water (got ${pack.views.coast.depth})`);
  assert.ok(pack.port.city?.typedCount >= 40, `Giza Necropolis places full monumental complex (got ${pack.port.city?.typedCount})`);
  assert.ok(pack.port.city.typedNames.some((n) => /Khufu/.test(n)), 'Great Pyramid of Khufu placed');
  assert.ok(pack.port.city.typedNames.some((n) => /Khafre/.test(n)), 'Pyramid of Khafre placed');
  assert.ok(pack.port.city.typedNames.some((n) => /Menkaure/.test(n)), 'Pyramid of Menkaure placed');
  assert.ok(pack.port.city.typedNames.some((n) => /Sphinx/.test(n)), 'Tripo HD Great Sphinx placed');
  assert.ok(pack.port.streets?.people >= 80, `Giza Royal Harbor populates bustling Ancient Egyptian townsfolk (got ${pack.port.streets?.people})`);
  assert.ok((pack.port.streets?.vendorCount ?? 0) >= 8, `Giza market stalls are staffed by live vendors (got ${pack.port.streets?.vendorCount})`);
  assert.equal(regionalCultureForPort(pack.port), 'ancient-egypt');
  assert.deepEqual(townsfolkBodiesFor('egyptian'), ['egyptian-male', 'egyptian-female']);
  assert.ok(CREW_CONTINUUM_BODIES.some((b) => b.id === 'egyptian-male') && CREW_CONTINUUM_BODIES.some((b) => b.id === 'egyptian-female'), 'Sculpted Egyptian One Continuum bodies registered');
  assert.ok(ANCESTRY_ALLELE_POOLS.nile_egyptian, 'Nile Egyptian diploid founding genome pool exists');
  assert.ok(['nile_egyptian', 'west_central_african'].includes(foundingPoolForPerson({ personId: 7, regionalCulture: 'ancient-egypt' })), 'Ancient Egypt resolves strictly to Nile Valley & Nubian founding pools');

  const nileCo = createCompany(undefined, 'lusoria', { fullWatch: true, crewCulture: 'ancient-egypt' });
  assert.equal(nileCo.crewCulture, 'ancient-egypt');
  const rowers = nileCo.crew.filter((s) => Boolean(s.stationId));
  assert.ok(rowers.length >= 16, `Ancient Nile rowing vessel staffs full oarsman benches (got ${rowers.length})`);
  assert.ok(rowers.every((s) => s.sex === 'male' && s.attireTheme === 'ancient-egypt' && (s.compMask & 256) !== 0 && ((s.compMask >>> 6) & 3) === 0), 'Nile oarsmen are clean-shaven Egyptian men wearing white linen schenti');
  assert.equal((egyptianGroomCompMask('male', 3) & 256) !== 0, true);
  assert.equal(regionalVesselStyleFor(pack.region, pack.port), 'ancient-nile');
  assert.equal(regionalVesselNamingProfileFor(pack.region, pack.port), 'ancient-egypt');

  // Verify deterministic 1.0x cinema frame-stepping clock exists so captured sailing & deck videos never accidentally time-lapse
  const mainSrc = readSrc('js/main.js');
  assert.match(mainSrc, /window\.oceanCinemaClock\s*=\s*\{[\s\S]*async step\(/, 'js/main.js exposes deterministic window.oceanCinemaClock for true 1x real-time video capture');
  assert.match(mainSrc, /if \(cinemaClock\.active && !cinemaClock\.stepping\) return;/, 'cinemaClock halts free-running rAF between captured frames');
});

test('Cycle 3A: Dhow/Junk non-glass wooden stern lattice, Hawaiʻi 1778 First Contact, Cape Town Table Bay & crisp prop cards', async () => {
  const { createAdditionalShipMesh } = await import('../js/additional-ships.js');
  const { LANDFALL_SCENARIOS, scenarioStageURL, resolveGlobalCoastalRegion } = await import('../js/landfall.js');
  const { INDIGENOUS_DRESS } = await import('../js/indigenous-dress.js');
  const { SOVEREIGN_INDIGENOUS_POLITIES } = await import('../js/indigenous-sovereignty.js');

  // 1. Dhow & Ming Junk replace European crown-glass (mat 11) with dark recessed timber mashrabiya/louver slats.
  for (const modelId of ['arab-dhow', 'asian-junk']) {
    const groups = [];
    const raw = createAdditionalShipMesh(modelId, { groups });
    const winPart = groups.find((p) => p.id === 'stern.windows');
    assert.ok(winPart && winPart.vertexCount > 0, `${modelId} retains carved wooden stern.windows group`);
    let glassVerts = 0;
    for (let i = 0; i < winPart.vertexCount; i++) {
      if (Math.round(raw[(winPart.firstVertex + i) * 9 + 6]) === 11) glassVerts++;
    }
    assert.equal(glassVerts, 0, `${modelId} stern.windows uses zero European mat-11 glass panes`);
  }
  const dhowGroups = [];
  const dhowRaw = createAdditionalShipMesh('arab-dhow', { groups: dhowGroups });
  const dhowLantern = dhowGroups.find((p) => p.id === 'stern.lantern');
  assert.ok(dhowLantern && dhowLantern.vertexCount > 0, 'arab-dhow retains carved sternpost finial/oil brazier');
  let dhowGlassLantern = 0;
  for (let i = 0; i < dhowLantern.vertexCount; i++) {
    if (Math.round(dhowRaw[(dhowLantern.firstVertex + i) * 9 + 6]) === 11) dhowGlassLantern++;
  }
  assert.equal(dhowGlassLantern, 0, 'arab-dhow stern finial/brazier uses zero European glass lantern panes');

  // 2. Hawaiʻi 1778 First Contact (Waimea Bay, Kauaʻi)
  const hawaiiSc = LANDFALL_SCENARIOS.find((s) => s.id === 'hawaii-first-contact-1778');
  assert.ok(hawaiiSc, 'hawaii-first-contact-1778 scenario registered');
  const hawaiiUrl = scenarioStageURL('http://127.0.0.1:8093/', hawaiiSc);
  assert.equal(hawaiiUrl.searchParams.get('region'), 'waimea-kauai');
  assert.equal(hawaiiUrl.searchParams.get('year'), '1778');
  assert.match(hawaiiUrl.searchParams.get('fleet') || '', /taino-canoe:friendly/);
  const kauai = resolveGlobalCoastalRegion({ id: 'waimea-kauai', year: 1778 });
  assert.equal(kauai.hasIndigenousSettlement, true);
  assert.equal(kauai.indigenousSettlement?.cultureId, 'polynesian-hawaii');
  assert.equal(kauai.hasColonialPort, false);
  assert.ok(INDIGENOUS_DRESS['polynesian-hawaii'], 'polynesian-hawaii kapa dress registered');
  assert.ok(SOVEREIGN_INDIGENOUS_POLITIES['polynesian-hawaii'], 'Kingdom of Kauaʻi sovereignty registered');
  assert.ok(ANCESTRY_ALLELE_POOLS.polynesian_hawaii, 'polynesian_hawaii diploid genome pool registered');
  assert.equal(foundingPoolForPerson({ personId: 5, indigenous: true, cultureId: 'polynesian-hawaii' }), 'polynesian_hawaii');

  // 3. Cape Town · Table Bay (1679)
  const capeSc = LANDFALL_SCENARIOS.find((s) => s.id === 'cape-town-table-bay-1679');
  assert.ok(capeSc, 'cape-town-table-bay-1679 scenario registered');
  const capeUrl = scenarioStageURL('http://127.0.0.1:8093/', capeSc);
  assert.equal(capeUrl.searchParams.get('region'), 'cape-town');
  assert.equal(capeUrl.searchParams.get('colors'), 'netherlands');
  assert.ok(PLACE_LANDMARKS['cape-town']?.length >= 3, 'Cape Town Table Bay landmarks registered');
  assert.ok(FORT_RECORDS['cape-town']?.forts?.some((f) => /Castle of Good Hope/i.test(f.name)), 'Castle of Good Hope fort record present');

  // 4. Crisp solid octahedral prop cards & shadow reception
  const cardsWgsl = readSrc('js/wgsl/continuum-cards.js');
  assert.match(cardsWgsl, /tintMode==\$\{CONTINUUM_CARD_TINT_NONE\}u[\s\S]*smoothstep\(0\.14,0\.56,alpha\)/, 'prop octahedral cards sharpen solid coverage');
  assert.match(cardsWgsl, /tintMode==\$\{CONTINUUM_CARD_TINT_NONE\}u[\s\S]*landShadowVisibility\(propShAt/, 'prop octahedral cards receive live building cast shadows');
});
