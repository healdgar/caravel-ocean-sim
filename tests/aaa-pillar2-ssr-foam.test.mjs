import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WATER_FILTER_HIZ_MIP0, WATER_FILTER_HIZ_MIP, ssrBindingsWGSL, stripSSRWGSL } from '../js/wgsl/ssr.js';
import { createOpticalOcean, withFleetHullCount } from '../js/wgsl/ocean.js';
import { INLAND_WATER_WGSL } from '../js/wgsl/inland-water.js';
import { COASTAL_WATER, TERRAIN_LAND, TERRAIN_CITY, withCoastalRockLand } from '../js/wgsl/terrain.js';

function countFragmentSampledTextures(wgsl, vertexOnlyNames = []) {
  const skip = new Set(vertexOnlyNames);
  const matches = [...wgsl.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var\s+(\w+)\s*:\s*(texture_(?!storage)\w+)/g)];
  const names = new Set();
  for (const m of matches) {
    if (!skip.has(m[3])) names.add(m[3]);
  }
  return names;
}

test('Pillar 2: SSR Hi-Z mip pyramid filters HDR with saneHDR and packs conservative min linear depth in alpha', () => {
  assert.match(WATER_FILTER_HIZ_MIP0, /saneHDR/);
  assert.match(WATER_FILTER_HIZ_MIP0, /0\.05\s*\/\s*max\(revZ/);
  assert.match(WATER_FILTER_HIZ_MIP0, /textureStore\(dst,\s*vec2i\(id\.xy\),\s*vec4f\(color,\s*linZ\)\)/);
  assert.match(WATER_FILTER_HIZ_MIP, /min\(min\(ta\.a,\s*tb\.a\),\s*min\(tc\.a,\s*td\.a\)\)/);
  assert.ok(!/\bdiscard\s*;/.test(WATER_FILTER_HIZ_MIP0));
  assert.ok(!/\bdiscard\s*;/.test(WATER_FILTER_HIZ_MIP));
});

test('Pillar 2: ssrTrace enforces camera continuity, binary bisection, above-water check, zero discard, and roughness cone mip', () => {
  const wgsl = ssrBindingsWGSL(3, 5, 6, 'opticsSampler');
  assert.match(wgsl, /@group\(3\)\s*@binding\(5\)\s*var\s+ssrSceneTex:\s*texture_2d<f32>;/);
  assert.match(wgsl, /@group\(3\)\s*@binding\(6\)\s*var<uniform>\s*ssrHiZ:\s*SSRHiZ;/);
  assert.match(wgsl, /fn ssrTrace\(/);
  assert.match(wgsl, /hitWorldY\s*<\s*worldPos\.y\s*-\s*0\.25/);
  assert.match(wgsl, /textureSampleLevel\(ssrSceneTex,\s*opticsSampler,\s*hitUV,\s*ssrLod\)/);
  assert.ok(!/\bdiscard\s*;/.test(wgsl));
  assert.ok(!/textureSample\(/.test(wgsl), 'SSR must use explicit LOD / textureLoad for uniform control flow');
});

test('Pillar 2: coastalOcean, inlandWater, and TERRAIN_LAND all wire Hi-Z SSR while staying <= 16 fragment sampled textures', () => {
  const oceanSrc = withFleetHullCount(createOpticalOcean(COASTAL_WATER, true, true, true, true), 4);
  assert.match(oceanSrc, /let ssrHit = ssrTrace\(/);
  assert.match(fs.readFileSync(new URL('../js/wgsl/ocean.js', import.meta.url), 'utf8'), /\/let\\s\+refl\\s\*=\\s\*textureSampleLevel/, 'ocean SSR injection uses whitespace-insensitive regex for minified WGSL');
  assert.match(oceanSrc, /let cSrc = waterSourceSample\(/, 'ocean computes screen-space structure/shore contact foam collar');
  assert.ok(!oceanSrc.includes('var ssrSceneTex'), 'ocean shares group 3 binding 4 (aboveWaterSource/waterCopy) so it adds zero sampled textures');
  const oceanFragTex = countFragmentSampledTextures(oceanSrc, ['dispTex', 'solidShadow', 'canvasShadow', 'canvasFilter', 'wakeTex2']);
  assert.ok(oceanFragTex.size <= 16, `coastalOcean fragment sampled textures ${oceanFragTex.size} must be <= 16`);

  assert.match(INLAND_WATER_WGSL, /let ssrHit = ssrTrace\(/);
  const inlandFragTex = countFragmentSampledTextures(INLAND_WATER_WGSL, ['dispTex']);
  assert.ok(inlandFragTex.size <= 16, `inlandWater fragment sampled textures ${inlandFragTex.size} must be <= 16`);

  assert.match(TERRAIN_LAND, /landWetSSR=ssrTrace\(/);
  const landFragTex = countFragmentSampledTextures(TERRAIN_LAND);
  assert.ok(landFragTex.size <= 16, `TERRAIN_LAND fragment sampled textures ${landFragTex.size} must be <= 16`);
  const landRockFragTex = countFragmentSampledTextures(withCoastalRockLand(TERRAIN_LAND));
  assert.ok(landRockFragTex.size <= 16, `withCoastalRockLand(TERRAIN_LAND) fragment sampled textures ${landRockFragTex.size} must be <= 16`);
  const landCaptureTex = countFragmentSampledTextures(stripSSRWGSL(TERRAIN_LAND));
  assert.ok(landCaptureTex.size + 2 <= 16, `TERRAIN_LAND submerged capture (${landCaptureTex.size} + 2 sea-cut) must be <= 16`);
  // Verify stripSSRWGSL survives build.mjs WGSL minification (comments & spaces stripped).
  const minifiedLand = TERRAIN_LAND.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').replace(/\s+/g, ' ').replace(/ ?([{}()[\],;:=<>*&|^!%@.]) ?/g, '$1');
  const minStripped = stripSSRWGSL(minifiedLand);
  assert.ok(!minStripped.includes('ssrSceneTex'), 'stripSSRWGSL removes ssrSceneTex even after WGSL minification');
  assert.ok(minStripped.includes('fn ssrTrace('), 'stripSSRWGSL leaves ssrTrace stub intact after minification');

  assert.match(TERRAIN_CITY, /landWetSSR=vec4f\(0\.0\);/);
  assert.ok(!TERRAIN_CITY.includes('var ssrSceneTex'), 'TERRAIN_CITY keeps card baking lean with zero extra SSR texture');
  assert.match(COASTAL_WATER, /fn coastalSwashRich\(/, 'coastalSwashRich renders surf-driven swash & lacy foam');
  assert.match(COASTAL_WATER, /let drainStreaks=/, 'coastalSwashRich renders receding drain streaks');
});

test('Pillar 2: forest, meadow, and marine flora bind per-cascade activeLandShadows.uniform (never hardcoded farUniform)', () => {
  const terrainSrc = fs.readFileSync(new URL('../js/terrain.js', import.meta.url), 'utf8');
  assert.match(terrainSrc, /createForestRenderer\(\{[^}]*shadowUniform:activeLandShadows\.uniform/);
  assert.match(terrainSrc, /createMeadowGrass\(\{[^}]*shadowUniform:activeLandShadows\.uniform/);
  assert.match(terrainSrc, /createSectionMeadowGrass\(rec,\{[^}]*shadowUniform:activeLandShadows\.uniform/);
  assert.match(terrainSrc, /createMarineFlora\(\{[^}]*shadowUniform:activeLandShadows\.uniform/);
});

test('Pillar 2: build.mjs, terrain.js, inland-water.js, and main.js wire Hi-Z SSR pyramid end to end', () => {
  const buildSrc = fs.readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  const terrainSrc = fs.readFileSync(new URL('../js/terrain.js', import.meta.url), 'utf8');
  const inlandSrc = fs.readFileSync(new URL('../js/inland-water.js', import.meta.url), 'utf8');
  const mainSrc = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.match(buildSrc, /'js\/wgsl\/ssr\.js'/);
  assert.match(terrainSrc, /setSSRResources/);
  assert.match(inlandSrc, /27,\s*28/);
  assert.match(mainSrc, /WATER_FILTER_HIZ_MIP0/);
  assert.match(mainSrc, /terrain\?\.setSSRResources\?\./);
  assert.match(mainSrc, /underwater\?aboveWaterColor\.createView\(\):waterCopy\.createView\(\)/);
  assert.match(mainSrc, /underwater\?ssrDisabledHiZBuf:continuumHiZUniform\(device\)/);
});
