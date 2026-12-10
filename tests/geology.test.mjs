// Copyright (c) 2026 Six Cailloux, LLC. MIT.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GEOLOGY_BEDROCK_STYLES,
  estimatePleistoceneGlaciation,
  estimateGlobalGeologyProfile,
  classifyMacrostratUnits,
  fetchPublicGeologyProfile,
  packGeologyFloat,
  unpackGeologyFloat,
} from '../js/geology.js';
import { drownTerrariumOceanDatumOffset } from '../js/coastal-world.js';

test('Pleistocene glaciation model captures global LGM ice sheets accurately', () => {
  assert.ok(estimatePleistoceneGlaciation(43.836, -69.506) > 0.85, 'Maine coast glaciated');
  assert.ok(estimatePleistoceneGlaciation(58.20, -6.75) > 0.90, 'Scottish Hebrides glaciated');
  assert.ok(estimatePleistoceneGlaciation(60.39, 5.32) > 0.90, 'Western Norway glaciated');
  assert.ok(estimatePleistoceneGlaciation(-51.73, -72.50) > 0.90, 'Patagonia glaciated');
  assert.ok(estimatePleistoceneGlaciation(-44.67, 167.92) > 0.85, 'Fiordland NZ glaciated');
  assert.equal(estimatePleistoceneGlaciation(17.635, -63.238), 0, 'Caribbean Saba unglaciated');
  assert.equal(estimatePleistoceneGlaciation(38.71, -9.14), 0, 'Lisbon unglaciated');
  assert.equal(estimatePleistoceneGlaciation(29.15, -89.25), 0, 'Mississippi Delta unglaciated');
});

test('Macrostrat classifier reproduces real global geology across Maine, Scotland, Cape Cod, Dover, Iceland and deltas', () => {
  // 1. Pemaquid Point, Maine: Bucksport thin-banded metamorphic schist/gneiss + Attenuated Drift + Presumpscot glaciomarine clay
  const pemaquid = classifyMacrostratUnits(
    [
      {
        source_id: 481,
        scale: 'medium',
        name: 'Bucksport Formation',
        strat_name: 'Bucksport Formation',
        t_age: 358.86,
        b_age: 486.85,
        lith: 'limestone, sandstone',
        descrip: 'thin-banded limey quartzite-uniform bands of light-greenish and dark-gray to purple bands... biotite rich... amphibolite facies... greenschist facies',
      },
      {
        source_id: 536,
        scale: 'medium',
        name: 'Attenuated Drift',
        t_age: 0.0117,
        b_age: 0.129,
        lith: '',
        descrip: 'Thin discontinuous deposits of sandy till separated by numerous or extensive bedrock outcrops on which are scattered erratics.',
      },
      {
        source_id: 539,
        scale: 'medium',
        name: 'Glaciomarine Deposits (Fine-Grained Facies)',
        t_age: 0.0117,
        b_age: 0.129,
        lith: 'clay, gravel, sand, silt',
        descrip: 'Commonly a clayey silt (the Presumpscot Formation).',
      },
    ],
    { latitude: 43.836, longitude: -69.506 }
  );
  assert.equal(pemaquid.bedrockStyle, 'striated-metamorphic');
  assert.equal(pemaquid.veinStyle, 'pink-pegmatite');
  assert.ok(pemaquid.glaciated >= 0.9);
  assert.ok(pemaquid.striationStrength >= 0.85);
  assert.ok(pemaquid.rockHeadlandBias >= 0.85);
  assert.equal(pemaquid.hasGlaciomarineClay, true);
  assert.equal(pemaquid.hasExposedOutcrops, true);

  // 2. Acadia, Maine: Devonian Cadillac Mountain granite pluton + Bedrock outcrop
  const acadia = classifyMacrostratUnits(
    [
      {
        source_id: 133,
        scale: 'medium',
        name: 'Devonian granite (intrusive breccia texture)',
        t_age: 358.9,
        b_age: 419.2,
        lith: 'Major:{granite}',
        descrip: 'Cadillac Mountain pluton',
      },
      {
        source_id: 539,
        scale: 'medium',
        name: 'Bedrock',
        lith: '',
        descrip: 'Area of extensive bedrock outcrop',
      },
    ],
    { latitude: 44.33, longitude: -68.18 }
  );
  assert.equal(acadia.bedrockStyle, 'granitic');
  assert.ok(acadia.rockHeadlandBias >= 0.85);
  assert.ok(acadia.riverSiltBias < 0, 'crystalline granite watersheds run clear');

  // 3. Isle of Lewis, Scotland: Archean Lewisian gneiss (same Caledonian-Appalachian glaciated gneiss family as Maine!)
  const lewis = classifyMacrostratUnits(
    [
      { source_id: 23, scale: 'medium', name: 'Lewisian Complex', t_age: 541, b_age: 4000, lith: 'gneiss', descrip: '' },
      { source_id: 147, scale: 'small', name: 'Proterozoic I gneiss', t_age: 1000, b_age: 2500, lith: 'gneiss', descrip: 'undifferentiated metamorphic' },
    ],
    { latitude: 58.20, longitude: -6.75 }
  );
  assert.equal(lewis.bedrockStyle, 'striated-metamorphic');
  assert.ok(lewis.glaciated >= 0.9);
  assert.ok(lewis.striationStrength >= 0.8);
  assert.ok(lewis.rockHeadlandBias >= 0.85);

  // 4. Cape Cod, MA: thick surficial glacial outwash sand & gravel burying deep Proterozoic granite/gneiss
  const capeCod = classifyMacrostratUnits(
    [
      {
        source_id: 482,
        scale: 'large',
        name: 'Granite, gneiss, and schist, undivided',
        t_age: 538.8,
        b_age: 1000,
        lith: 'gneiss, granite, schist',
        descrip: 'Plutonic and metamorphic rocks',
      },
      {
        source_id: 536,
        scale: 'medium',
        name: 'Outwash Sand And Gravel And Underlying Lake Deposits',
        t_age: 0.0117,
        b_age: 0.129,
        lith: 'gravel, sand, minor clay, minor silt',
        descrip: 'Pale-yellow medium to coarse sand and pebble gravel. Thickness 5-30 m.',
      },
      { source_id: 7, scale: 'small', name: 'Quaternary sedimentary', t_age: 0, b_age: 2.588, lith: 'sedimentary', descrip: '' },
      { source_id: 154, scale: 'tiny', name: 'Cenozoic sedimentary rocks', t_age: 0.0117, b_age: 2.588, lith: 'sedimentary rocks', descrip: '' },
    ],
    { latitude: 41.80, longitude: -69.98 }
  );
  assert.equal(capeCod.bedrockStyle, 'alluvial-soft', 'thick glacial outwash sand buries basement on Cape Cod');
  assert.ok(capeCod.rockHeadlandBias < 0.15, 'Cape Cod stays sandy, not rocky granite');

  // 5. Dover, UK: White Chalk Subgroup & Macrostrat small-scale "Late Cretaceous limestone"
  const dover = classifyMacrostratUnits(
    [{ source_id: 23, scale: 'medium', name: 'White Chalk Subgroup', t_age: 66, b_age: 100.5, lith: 'chalk', descrip: '' }],
    { latitude: 51.13, longitude: 1.32 }
  );
  assert.equal(dover.bedrockStyle, 'chalk');
  assert.ok(dover.coastalTurbidityBoost >= 0.2);

  const doverMacro = classifyMacrostratUnits(
    [{ source_id: 147, scale: 'small', name: 'Late Cretaceous limestone', t_age: 66, b_age: 100.5, lith: 'limestone', descrip: '' }],
    { latitude: 51.132, longitude: 1.355 }
  );
  assert.equal(doverMacro.bedrockStyle, 'chalk', 'northern European Late Cretaceous limestone maps to chalk');
  assert.equal(doverMacro.bedrockStyleCode, GEOLOGY_BEDROCK_STYLES.chalk);

  // 6. Vik, Iceland & young Pleistocene basalt at any latitude (e.g. Galapagos 0.5S, 90.5W): consolidated volcanic bedrock, never surficial!
  const iceland = classifyMacrostratUnits(
    [{ source_id: 147, scale: 'medium', name: 'Pleistocene basalt', t_age: 0.1, b_age: 2.6, lith: 'basalt group', descrip: 'volcanic' }],
    { latitude: -0.5, longitude: -90.5 }
  );
  assert.equal(iceland.bedrockStyle, 'volcanic-basalt');
  assert.deepEqual(iceland.boulderArchetypes.filter((a) => a === 3).length, 5);

  // 7. Kyoto alluvial plain: unconsolidated gravel/sand/mud -> high river silt load
  const kyoto = classifyMacrostratUnits(
    [{ source_id: 701, scale: 'medium', name: 'Alluvium', t_age: 0, b_age: 0.01, lith: 'gravel sand mud', descrip: 'alluvial floodplain' }],
    { latitude: 35.50, longitude: 135.75 }
  );
  assert.equal(kyoto.bedrockStyle, 'alluvial-soft');
  assert.ok(kyoto.riverSiltBias >= 0.25, 'alluvial mud watersheds carry heavy river silt');
});

test('23-bit geology float packing is lossless in IEEE-754 f32', () => {
  const sample = estimateGlobalGeologyProfile({ latitude: 43.836, longitude: -69.506 });
  const packed = packGeologyFloat(sample);
  const f32 = Math.fround(packed);
  assert.equal(f32, packed, 'packed integer fits exactly in IEEE-754 float32 mantissa');
  const decoded = unpackGeologyFloat(f32);
  assert.equal(decoded.active, true);
  assert.equal(decoded.bedrockStyleCode, GEOLOGY_BEDROCK_STYLES[sample.bedrockStyle]);
  assert.ok(Math.abs(decoded.glaciated - sample.glaciated) <= 1 / 15 + 1e-6);
  assert.ok(Math.abs(decoded.striationStrength - sample.striationStrength) <= 1 / 15 + 1e-6);
  assert.ok(Math.abs(decoded.riverSiltBias - sample.riverSiltBias) <= 1 / 16 + 1e-6);
  assert.equal(unpackGeologyFloat(0).active, false, 'zero decodes to inactive neutral');
});

test('fetchPublicGeologyProfile falls back cleanly when water-only coastal point triggers inland probe', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (calls.length === 1) {
      return { ok: true, json: async () => ({ success: { data: [{ name: 'water', lith: 'water' }] } }) };
    }
    return {
      ok: true,
      json: async () => ({
        success: {
          data: [
            { source_id: 23, scale: 'medium', name: 'Lewisian Complex', t_age: 541, b_age: 4000, lith: 'gneiss', descrip: '' },
          ],
        },
      }),
    };
  };
  const prof = await fetchPublicGeologyProfile(58.111, -6.711, {
    inlandPoint: { lat: 58.122, lon: -6.725 },
    fetchImpl: mockFetch,
  });
  assert.equal(calls.length, 2, 'probed inland after shoreline hit water polygon');
  assert.equal(prof.source, 'macrostrat-v2');
  assert.equal(prof.bedrockStyle, 'striated-metamorphic');
});

test('drownTerrariumOceanDatumOffset drowns sea-connected lifted ocean shelves without touching forest or inland lakes', () => {
  const n = 16;
  const span = 1600;
  const rawDem = new Float32Array(n * n);
  const rgba = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      let r = 28, g = 52, b = 30; // dark spruce forest
      if (i <= 4) {
        rawDem[k] = -2.0; // real open ocean
        r = 18; g = 40; b = 68;
      } else if (i <= 8) {
        rawDem[k] = 1.15; // lifted AWS Terrarium tidal datum ocean shelf!
        r = 22; g = 46; b = 74;
      } else if (i === 14 && j === 8) {
        rawDem[k] = 1.15; // isolated inland pond surrounded by forest (must NOT be drowned!)
        r = 18; g = 40; b = 68;
      } else {
        rawDem[k] = 1.45; // flat forested shore
      }
      rgba[k * 4] = r; rgba[k * 4 + 1] = g; rgba[k * 4 + 2] = b; rgba[k * 4 + 3] = 255;
    }
  }
  const drowned = drownTerrariumOceanDatumOffset(rawDem, n, span, { size: n, rgba });
  assert.equal(drowned, 4 * n, 'drowns every sea-connected lifted open-water shelf cell');
  assert.equal(rawDem[8 * n + 6], -0.5, 'lifted ocean shelf cell drowned to -0.5 m');
  assert.ok(Math.abs(rawDem[8 * n + 11] - 1.45) < 1e-5, 'dark spruce coastal forest stays dry');
  assert.ok(Math.abs(rawDem[8 * n + 14] - 1.15) < 1e-5, 'isolated inland pond stays untouched');
});
