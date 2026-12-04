// Copyright (c) 2026 Six Cailloux, LLC. MIT.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  BOTANICAL_ORGAN, BOTANICAL_FLORA_TYPES, BOTANICAL_FLORA_SEASON_BYTES,
  meadowSeasonMetrics, meadowSeasonalWildMixes, packBotanicalFloraSeason,
} from '../js/meadow-phenology.js';
import {
  BOTANICAL_FLORA_ASSETS, validateBotanicalFlora, botanicalFloraVertex,
} from '../js/botanical-flora.js';
import { botanicalFloraStandWGSL, BOTANICAL_FLORA_SPEC } from '../js/wgsl/botanical-flora.js';
import { checkContinuumAtlas, continuumAtlasTypes } from '../js/continuum-format.js';
import { MEADOW_SWARDS, packMeadowSward } from '../js/meadow-grass.js';
import { MEADOW_GROUND, MEADOW_GROUND_MIX, MEADOW_LITTER_MIX, meadowGrowthDay } from '../js/meadow-crops.js';
import { MEADOW_MIX_BYTES, MEADOW_SWARD_BYTES, meadowBladesComputeWGSL, meadowBladesDrawWGSL } from '../js/wgsl/meadow-blades.js';

const LISBON_CLIMATE = {
  latitude: 38.7,
  forestPackKind: 'portugal',
  monthlyTempC: [11.5, 12.4, 14.3, 15.6, 18.0, 21.2, 23.6, 23.9, 22.1, 18.7, 14.8, 12.2],
  monthlyPrecipMm: [100, 85, 55, 65, 50, 16, 4, 6, 32, 95, 125, 120],
};
const QUEBEC_CLIMATE = {
  latitude: 46.8,
  forestPackKind: 'northern',
  monthlyTempC: [-12.8, -10.6, -4.5, 3.8, 11.2, 16.5, 19.3, 18.1, 12.8, 6.4, -0.2, -8.8],
  monthlyPrecipMm: [86, 70, 72, 82, 105, 112, 120, 108, 116, 102, 98, 92],
};
const CARIBBEAN_CLIMATE = {
  latitude: 17.6,
  forestPackKind: 'subtropical',
  monthlyTempC: [25.2, 25.1, 25.6, 26.4, 27.3, 28.0, 28.3, 28.5, 28.3, 27.8, 26.8, 25.8],
  monthlyPrecipMm: [55, 42, 38, 48, 95, 85, 92, 115, 145, 160, 130, 75],
};

test('botanical flora continuum atlas: 16 archetypes, <1 MiB gzipped, valid One-Continuum format', () => {
  const manifestPath = new URL(`../${BOTANICAL_FLORA_ASSETS['manifest.json']}`, import.meta.url);
  const atlasPath = new URL(`../${BOTANICAL_FLORA_ASSETS['atlas.bin.gz']}`, import.meta.url);
  const manifest = validateBotanicalFlora(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
  const gzip = fs.readFileSync(atlasPath);
  assert.ok(gzip.byteLength > 20_000 && gzip.byteLength < 1024 * 1024, `expected compact gzipped atlas < 1 MiB, got ${gzip.byteLength}`);
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  assert.equal(sha(gzip), manifest.atlas.gzip.sha256);
  const raw = zlib.gunzipSync(gzip);
  assert.equal(sha(raw), manifest.atlas.sha256);
  assert.equal(raw.byteLength, manifest.atlas.bytes);
  const words = checkContinuumAtlas(new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4), 'botanical flora test');
  const types = continuumAtlasTypes(words);
  assert.equal(types.length, BOTANICAL_FLORA_TYPES.length);
  for (const t of manifest.types) {
    assert.ok(t.sourceTriangles >= 120, `${t.name} has real botanical detail (${t.sourceTriangles} tris)`);
    assert.equal(t.chain.coreTriangles, 12, `${t.name} collapses to closed 12-tri core`);
    assert.ok(t.span >= 0.4 && t.span <= 2.2, `${t.name} span ${t.span} m is metric`);
  }
  // Semantic organ vertex packing round-trip
  const v = botanicalFloraVertex({ colour: [0.1, 0.25, 0.05], along: 0.75, organ: BOTANICAL_ORGAN.HEAD, organSeed: 0.5, acrossFold: 0.0 });
  assert.equal((v.high >> 8) & 7, BOTANICAL_ORGAN.HEAD);
  assert.equal((v.word >>> 24) & 255, 0);
});

test('Mediterranean Portugal wild meadows respect all 4 seasons distinctly', () => {
  const spring = meadowSeasonMetrics('portugal', 104, LISBON_CLIMATE, LISBON_CLIMATE.latitude);
  const summer = meadowSeasonMetrics('portugal', 200, LISBON_CLIMATE, LISBON_CLIMATE.latitude);
  const autumn = meadowSeasonMetrics('portugal', 292, LISBON_CLIMATE, LISBON_CLIMATE.latitude);
  const winter = meadowSeasonMetrics('portugal', 14, LISBON_CLIMATE, LISBON_CLIMATE.latitude);

  // Spring: lush emerald, high wildflower bloom, low dryness
  assert.ok(spring.roles[0].freshGreen > 0.75, 'spring lowland has freshGreen flush');
  assert.ok(spring.roles[0].flowerScale > 0.75, 'spring wildflowers bloom');
  assert.ok(spring.roles[0].dryness < 0.15, 'spring is lush, not dry');
  assert.ok(spring.roles[0].leafTipTint[1] > spring.roles[0].leafTipTint[0] * 2.2, 'spring tips are vivid emerald green');

  // Summer (Mediterranean Lisbon): tall heading/seeding + strong upland/margin golden straw curing
  assert.ok(summer.roles[0].headScale > 0.85, 'summer panicles/seed heads at peak');
  assert.ok(summer.roles[1].dryness > 0.60, `Mediterranean July upland cures to straw (got ${summer.roles[1].dryness})`);
  assert.ok(summer.roles[2].dryness > 0.68, `Mediterranean July margin cures strongly (got ${summer.roles[2].dryness})`);
  assert.ok(summer.roles[1].leafTipTint[0] > summer.roles[1].leafTipTint[1] * 0.90, 'July upland tips warm to golden straw');

  // Autumn: seed heads shattered, shorter matted height, warm russet/ochre
  assert.ok(autumn.roles[0].headScale < 0.20, 'autumn seed heads have shattered');
  assert.ok(autumn.roles[0].heightScale < summer.roles[0].heightScale * 0.85, 'autumn sward mats shorter');

  // Winter: short dormant turf, ZERO seed heads, ZERO wildflowers
  assert.ok(winter.roles[0].heightScale < 0.56, `winter pasture is short dormant (got ${winter.roles[0].heightScale})`);
  assert.equal(winter.roles[0].headScale, 0, 'winter has zero seed heads');
  assert.equal(winter.roles[0].flowerScale, 0, 'winter has zero wildflowers');
  assert.ok(winter.roles[0].leafTipTint[1] < spring.roles[0].leafTipTint[1] * 0.75, 'winter greenness muted vs spring');

  // All dense Portugal wild mixes carry closed basal woven thatch (thatchStrength === 1.0)
  for (const s of [spring, summer, autumn, winter]) {
    for (const r of s.roles) assert.equal(r.thatchStrength, 1.0);
  }
});

test('Northern hard-winter vs Tropical wet/dry & Southern hemisphere phase flip', () => {
  const qbWinter = meadowSeasonMetrics('portugal', 15, QUEBEC_CLIMATE, QUEBEC_CLIMATE.latitude);
  const qbSummer = meadowSeasonMetrics('portugal', 195, QUEBEC_CLIMATE, QUEBEC_CLIMATE.latitude);
  const lisSummer = meadowSeasonMetrics('portugal', 195, LISBON_CLIMATE, LISBON_CLIMATE.latitude);
  assert.ok(qbWinter.roles[0].dryness > 0.75 && qbWinter.roles[0].heightScale < 0.42, 'Quebec winter is hard dormant cured turf');
  assert.ok(qbSummer.roles[1].dryness < lisSummer.roles[1].dryness * 0.4, 'Humid Quebec summer stays greener than dry Mediterranean Lisbon');

  const tropWet = meadowSeasonMetrics('tropical', 235, CARIBBEAN_CLIMATE, CARIBBEAN_CLIMATE.latitude);
  const tropDry = meadowSeasonMetrics('tropical', 75, CARIBBEAN_CLIMATE, CARIBBEAN_CLIMATE.latitude);
  assert.ok(tropWet.roles[1].heightScale > tropDry.roles[1].heightScale, 'Tropical savanna taller in wet season');
  assert.ok(tropDry.roles[1].dryness > tropWet.roles[1].dryness + 0.3, 'Tropical savanna cures in dry season');
  assert.equal(tropWet.roles[0].thatchStrength, 1.0, 'Tropical pasture has closed turf thatch');
  assert.equal(tropWet.roles[1].thatchStrength, 1.0, 'Tropical savanna has closed turf thatch');
  assert.equal(tropWet.roles[2].thatchStrength, 0.0, 'Tropical coastal sand strand has NO thatch so beach sand shows between tufts');

  // Southern hemisphere: July is winter, January is summer
  const southJulyDay = meadowGrowthDay(Date.UTC(1550, 6, 15), -34);
  const southJanDay = meadowGrowthDay(Date.UTC(1550, 0, 15), -34);
  const southJuly = meadowSeasonMetrics('portugal', southJulyDay, null, -34);
  const southJan = meadowSeasonMetrics('portugal', southJanDay, null, -34);
  assert.equal(southJuly.roles[0].flowerScale, 0, 'Southern hemisphere July is winter (no spring flowers)');
  assert.ok(southJan.roles[0].headScale > 0.7, 'Southern hemisphere January is summer (seed heads present)');
});

test('packMeadowSward & packBotanicalFloraSeason pack live seasonal wild mixes & sparse-vs-dense thatch flags', () => {
  const mixFloats = MEADOW_MIX_BYTES / 4;
  const springPack = packMeadowSward(MEADOW_SWARDS.portugal, 104, null, LISBON_CLIMATE, LISBON_CLIMATE.latitude);
  const summerPack = packMeadowSward(MEADOW_SWARDS.portugal, 200, null, LISBON_CLIMATE, LISBON_CLIMATE.latitude);
  const winterPack = packMeadowSward(MEADOW_SWARDS.portugal, 14, null, LISBON_CLIMATE, LISBON_CLIMATE.latitude);
  assert.equal(springPack.data.byteLength, MEADOW_SWARD_BYTES);

  // Far mean colors MUST genuinely change across Spring -> Summer -> Winter (previously frozen static!)
  const diff = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  assert.ok(diff(springPack.means[1], summerPack.means[1]) > 0.035, 'upland meadow shifts visibly Spring -> Summer');
  assert.ok(diff(springPack.means[0], winterPack.means[0]) > 0.025, 'lowland meadow shifts visibly Spring -> Winter');

  // Verify packed thatch.w flags (at float offset mix * mixFloats + 35)
  const f = new Float32Array(springPack.data);
  const thatchW = (mixIdx) => f[mixIdx * mixFloats + 35];
  assert.equal(thatchW(0), 1.0, 'Portugal lowland has closed basal thatch');
  assert.equal(thatchW(1), 1.0, 'Portugal upland has closed basal thatch');
  assert.equal(thatchW(2), 1.0, 'Portugal margin has closed basal thatch');
  assert.equal(thatchW(MEADOW_GROUND_MIX + MEADOW_GROUND.FALLOW), 0.0, 'Fallow has zero thatch (ploughed soil shows)');
  assert.equal(thatchW(MEADOW_GROUND_MIX + MEADOW_GROUND.VINES), 0.0, 'Vineyard has zero thatch (hoed earth shows)');
  assert.equal(thatchW(MEADOW_GROUND_MIX + MEADOW_GROUND.GARDEN), 0.0, 'Kitchen garden has zero thatch (loamy paths show)');
  assert.equal(thatchW(MEADOW_LITTER_MIX), 0.0, 'Forest litter uses real flat leaf bed, zero artificial thatch');

  // Tropical coastal strand must keep thatch.w = 0
  const tropF = new Float32Array(packMeadowSward(MEADOW_SWARDS.tropical, 200, null, CARIBBEAN_CLIMATE, CARIBBEAN_CLIMATE.latitude).data);
  assert.equal(tropF[0 * mixFloats + 35], 1.0);
  assert.equal(tropF[2 * mixFloats + 35], 0.0, 'Tropical coastal strand keeps bare sand between tufts');

  // Botanical flora season uniform packs cleanly with all finite floats
  const floraBuf = new Float32Array(BOTANICAL_FLORA_SEASON_BYTES / 4);
  packBotanicalFloraSeason('portugal', 104, LISBON_CLIMATE, LISBON_CLIMATE.latitude, floraBuf);
  assert.ok(floraBuf.every(Number.isFinite));
  assert.ok(floraBuf[15] > 0.7, 'spring flowerShow packed in role 0');
  packBotanicalFloraSeason('portugal', 14, LISBON_CLIMATE, LISBON_CLIMATE.latitude, floraBuf);
  assert.equal(floraBuf[11], 0, 'winter culmShow === 0 in role 0');
  assert.equal(floraBuf[15], 0, 'winter flowerShow === 0 in role 0');
});

test('WGSL contracts: vertical basal thatch closure, aperiodic MSAA dither, zero discard & TBDR resource limits', () => {
  const compute = meadowBladesComputeWGSL();
  const draw = meadowBladesDrawWGSL();
  const floraStand = botanicalFloraStandWGSL();
  const floraMat = BOTANICAL_FLORA_SPEC.wgsl();

  // Zero fragment discard anywhere (strict TBDR Rule 2 compliance)
  assert.doesNotMatch(draw, /\bdiscard\s*;/, 'meadowBladesDrawWGSL must not use discard');
  assert.doesNotMatch(floraMat, /\bdiscard\s*;/, 'botanicalFloraMaterial must not use discard');
  // Botanical flora MUST hide non-cluster convex far hulls so solid egg domes never appear over the GPU sward
  assert.match(floraMat, /if\s*\(\s*s\.what\s*!=\s*CONTINUUM_CLUSTER_ENTRY\s*\)\s*\{\s*\(\*v\)\.position\s*=\s*CONTINUUM_HIDDEN;/, 'botanicalFloraVarying hides solid far convex domes');

  // Periodic IGN continuumSamples removed from meadow blades/thatch to eliminate (dx=+15, dy=-24) polka-dot lattice
  const meadowBody = draw.slice(draw.indexOf('fn meadowBladeFragment'));
  assert.doesNotMatch(meadowBody, /\bcontinuumSamples\(/, 'meadowBladeFragment/thatch must use aperiodic hash MSAA dither, not periodic IGN');
  assert.match(draw, /fn meadowAperiodicSamples\(/, 'meadowBladesDrawWGSL defines aperiodic hash MSAA dither');
  assert.match(draw, /@vertex fn meadowThatchVS\(/, 'meadowBladesDrawWGSL defines concentric draped basal thatch VS');
  assert.match(draw, /@fragment fn meadowThatchFS\(/, 'meadowBladesDrawWGSL defines woven basal thatch FS');
  assert.match(draw, /turfClosed >= 0\.995/, 'dense meadows lock far-field hides to 1.0 even from 90 deg vertical overhead');

  // Storage buffer count <= 8 in botanicalFloraStandWGSL
  const standStorage = (floraStand.match(/var<storage\b/g) || []).length;
  assert.ok(standStorage <= 8, `botanicalFloraStandWGSL storage buffers (${standStorage}) <= 8`);
  // Tuft clumping & prostrate basal leaves active in sow pass
  assert.match(compute, /tuftTurnBias/, 'sow pass clumps finest levels into natural botanical tiller tufts');
  assert.match(compute, /let prostrate =/, 'sow pass lays prostrate basal rosette leaves for dense vertical cover');
});
