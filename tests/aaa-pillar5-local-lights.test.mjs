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
  getShipLanternAnchors,
  hullDesignToWorld,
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
  assert.match(apply4, /fn\s+llWaterShadow\(/);
  assert.match(apply4, /waterVis/);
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

async function makeLocalLightsHarness() {
  globalThis.GPUBufferUsage ??= { UNIFORM: 64, COPY_DST: 8, STORAGE: 128 };
  globalThis.GPUTextureUsage ??= {};
  const { createLocalLights } = await import('../js/local-lights.js');
  const writes = [];
  const device = {
    createBuffer: (d) => ({ ...d, destroy() {} }),
    queue: { writeBuffer: (b, o, data, off = 0, n) => writes.push({ label: b.label, data: Array.from(data.slice(off, off + (n ?? data.length))) }) },
    createComputePipelineAsync: async () => ({ getBindGroupLayout() {} }),
    createRenderPipelineAsync: async () => ({ getBindGroupLayout() {} }),
  };
  const ll = await createLocalLights({ device, shader: async () => ({}), frameUBO: {} });
  return { ll, writes };
}

test('Pillar 5: world fire records ({position:[x,y,z]}) upload finite fire lights at the fire', async () => {
  const { ll, writes } = await makeLocalLightsHarness();
  const fire = { position: [10, 2, -20], intensity: 0.8, age: 1, seed: 3 };
  const n = ll.update({ cam: { x: 0, y: 3, z: 0 }, sunElev: 0.6, exposure: 1, tradeFires: [fire] });
  assert.equal(n, 1);
  const list = writes.filter((w) => w.label === 'local lights list').at(-1);
  assert.ok(list, 'light list uploaded');
  const [x, y, z, radius] = list.data;
  assert.equal(x, 10);
  assert.ok(Math.abs(y - (2 + 1.6)) < 1e-5, `fire light y ${y}`);
  assert.equal(z, -20);
  assert.equal(radius, 46);
  assert.ok(list.data.slice(0, 8).every(Number.isFinite), `finite light ${list.data.slice(0, 8)}`);
});

test('Pillar 5: a light source with no finite position is rejected, never uploaded as NaN', async () => {
  const { ll } = await makeLocalLightsHarness();
  const n = ll.update({ cam: { x: 0, y: 3, z: 0 }, sunElev: 0.6, exposure: 1, tradeFires: [{ intensity: 0.8 }] });
  assert.equal(n, 0);
});

test('Pillar 5: ship lanterns anchor to physical 3D stern poop lanterns via hullData and binnacle stays deck-only WINDOW', async () => {
  const { ll, writes } = await makeLocalLightsHarness();
  // HMS Victory heading north (0 deg), length 69.34 m, beam 15.8 m, verticalScale 4.725 m/unit, heave 0.
  const hd = new Float32Array(24);
  hd[0] = 1; hd[1] = 0; hd[2] = 0; hd[3] = 4.725;
  hd[4] = 0; hd[5] = 1; hd[6] = 0;
  hd[8] = 0; hd[9] = 0; hd[10] = -1;
  hd[12] = 15.8; hd[13] = 69.34;
  hd[16] = 100; hd[17] = 0; hd[18] = 200;

  const victoryVessel = {
    modelId: 'victory',
    hullData: hd,
    boat: { modelId: 'victory', showProw: true, x: 100, z: 200, heading: 0, length: 69.34, beam: 15.8, heave: 0 },
  };
  const n = ll.update({ cam: { x: 140, y: 10, z: 200 }, sunElev: -0.05, exposure: 1.0, vessels: [victoryVessel] });
  assert.equal(n, 4, 'Victory emits 3 physical poop stern lanterns + 1 deck-only binnacle WINDOW light');
  const list = writes.filter((w) => w.label === 'local lights list').at(-1).data;
  const lights = [];
  for (let i = 0; i < n; i++) {
    const o = i * 8;
    lights.push({ x: list[o], y: list[o + 1], z: list[o + 2], r: list[o + 3], kind: Math.floor(list[o + 7]) });
  }
  const lanterns = lights.filter((l) => l.kind === LOCAL_LIGHT_KIND.LANTERN);
  const windows = lights.filter((l) => l.kind === LOCAL_LIGHT_KIND.WINDOW);
  assert.equal(lanterns.length, 3, 'three physical hexagonal stern poop lanterns');
  assert.equal(windows.length, 1, 'helm binnacle uses WINDOW kind so it never casts phantom water ribbons through the keel');
  for (const l of lanterns) {
    assert.ok(l.y > 11.0 && l.y < 12.2, `Victory stern lantern must sit at true ~11.3-11.7 m taffrail height, got y=${l.y.toFixed(2)}`);
    assert.ok(l.z > 200 + 69.34 * 0.5, `Victory stern lantern must overhang aft of transom (z=${l.z.toFixed(2)})`);
  }

  // Open ancient/indigenous craft and river barges carry no phantom midair brass stern lanterns.
  for (const openId of ['taino-canoe', 'oseberg', 'lusoria']) {
    assert.equal(getShipLanternAnchors(openId).stern.length, 0, `${openId} carries no brass stern lantern`);
  }
  const bargeCount = ll.update({
    cam: { x: 0, y: 5, z: 0 }, sunElev: -0.1, exposure: 1,
    tradeVessels: [{ archetype: 4, modelId: 'lusoria', x: 10, z: 10, length: 13, heave: 0 }],
  });
  assert.equal(bargeCount, 0, 'open river trade barges emit no floating brass stern lantern');

  // hullDesignToWorld exact parity check.
  const pt = hullDesignToWorld(hd, [0, 2.466, 6.2756]);
  assert.ok(Math.abs(pt[1] - 2.466 * 4.725) < 1e-4);
});
