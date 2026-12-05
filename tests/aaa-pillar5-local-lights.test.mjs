import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LOCAL_LIGHTS_MAX,
  LOCAL_LIGHT_PER_TILE,
  LOCAL_LIGHT_TILE,
  createLocalLightsApplyWGSL,
  createLocalLightsCullWGSL,
} from '../js/wgsl/local-lights.js';
import {
  LOCAL_LIGHT_KIND,
  buildPortLocalLights,
  localLightsDuskFactor,
} from '../js/local-lights.js';
import { GPU_PASS_NAMES, PRIMARY_GPU_PASS_NAMES } from '../js/profiler.js';

test('Pillar 5: tiled GPU local lights WGSL shaders obey TBDR & binding contracts', () => {
  const cull4 = createLocalLightsCullWGSL({ samples: 4 });
  const cull1 = createLocalLightsCullWGSL({ samples: 1 });
  const apply4 = createLocalLightsApplyWGSL({ samples: 4 });
  const apply1 = createLocalLightsApplyWGSL({ samples: 1 });

  assert.equal(LOCAL_LIGHT_TILE, 16);
  assert.equal(LOCAL_LIGHTS_MAX, 256);
  assert.equal(LOCAL_LIGHT_PER_TILE, 16);

  assert.match(cull4, /fn\s+localLightsCull\(/);
  assert.match(cull4, /texture_depth_multisampled_2d/);
  assert.match(cull1, /texture_depth_2d/);
  assert.match(cull4, /hasWater/);
  assert.match(cull4, /ribbonW/);

  assert.match(apply4, /fn\s+llLocalShadow\(/);
  assert.match(apply4, /fn\s+llWaterNormal\(/);
  assert.match(apply4, /fn\s+llGGX\(/);
  assert.match(apply4, /saneHDR/);
  assert.match(apply1, /texture_depth_2d/);

  // Zero discard in opaque/additive HDR apply pass (TBDR rule), and zero WGSL reserved keywords (e.g. `meta`).
  assert.ok(!/\bdiscard\b/.test(apply4.replace(/\/\/[^\n]*/g, '')), 'zero discard in localLightsApply');
  assert.ok(!/\bmeta\b/.test(cull4.replace(/\/\/[^\n]*/g, '')), 'no WGSL reserved keyword `meta` in localLightsCull');
  assert.ok(!/\bmeta\b/.test(apply4.replace(/\/\/[^\n]*/g, '')), 'no WGSL reserved keyword `meta` in localLightsApply');
});

test('Pillar 5: twilight/night activation curve is 0 at midday and ramps smoothly to 1 at dusk/night', () => {
  assert.equal(localLightsDuskFactor(0.45), 0);
  assert.equal(localLightsDuskFactor(0.16), 0);
  const dusk = localLightsDuskFactor(0.07);
  assert.ok(dusk > 0.35 && dusk < 0.65, `expected smooth mid-ramp at sunElev=0.07, got ${dusk}`);
  assert.equal(localLightsDuskFactor(-0.02), 1);
  assert.equal(localLightsDuskFactor(-0.25), 1);
});

test('Pillar 5: buildPortLocalLights deterministically populates quays, piers, forts, markets & streets', () => {
  const port = {
    center: { x: 100, z: 200 },
    waterfront: [
      { kind: 'quay', x: 100, y: 0, z: 180, width: 28, length: 12, deck: 2.2, yaw: 0 },
      { kind: 'pier', x: 140, y: 0, z: 175, width: 6, length: 22, deck: 2.1, yaw: 0.2 },
    ],
    works: [
      { kind: 'fort_bastion', x: 60, y: 8, z: 160, height: 9 },
    ],
    furniture: [
      { kind: 'well', x: 105, z: 215, yaw: 0 },
      { kind: 'stall', x: 122, z: 220, yaw: 0.5 },
    ],
    buildings: [
      { kind: 'tavern', x: 95, z: 235, width: 10, length: 8, yaw: 0 },
      { kind: 'house', x: 120, z: 240, width: 7, length: 6, yaw: 0 },
      { kind: 'house', x: 145, z: 245, width: 7, length: 6, yaw: 0 },
    ],
  };
  const groundAt = (x, z) => 2.0 + Math.max(0, (z - 180) * 0.05);
  const a = buildPortLocalLights(port, groundAt);
  const b = buildPortLocalLights(port, groundAt);
  assert.deepEqual(a, b, 'deterministic port light placement');
  assert.ok(a.length >= 6, `expected >= 6 port emitters, got ${a.length}`);
  assert.ok(a.some((l) => l.kind === LOCAL_LIGHT_KIND.LANTERN), 'has quay/pier/street lanterns');
  assert.ok(a.some((l) => l.kind === LOCAL_LIGHT_KIND.TORCH), 'has fort beacon / brazier torches');
  for (const l of a) {
    assert.ok(Number.isFinite(l.x) && Number.isFinite(l.y) && Number.isFinite(l.z));
    assert.ok(l.radius > 10 && l.power > 0);
  }
});

test('Pillar 5: GPU profiler registers Local lights pass names & build bundle stays synced', () => {
  assert.ok(GPU_PASS_NAMES.includes('Local lights cull'));
  assert.ok(GPU_PASS_NAMES.includes('Local lights apply'));
  assert.ok(PRIMARY_GPU_PASS_NAMES.includes('Local lights cull'));
  assert.ok(PRIMARY_GPU_PASS_NAMES.includes('Local lights apply'));

  const built = fs.readFileSync('ocean.html', 'utf8');
  assert.match(built, /localLightsCull/);
  assert.match(built, /llWaterNormal/);
  assert.match(built, /window\.oceanLocalLights/);
});
