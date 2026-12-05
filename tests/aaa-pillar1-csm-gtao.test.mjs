import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  fitLandShadow,
  createLandShadows,
  LAND_SHADOW_RESOLUTION,
  LAND_SHADOW_NEAR_RADIUS,
  LAND_SHADOW_NEAR_MAX_CAM_DIST,
} from '../js/shadows.js';
import { TERRAIN_LAND, TERRAIN_CITY } from '../js/wgsl/terrain.js';
import {
  createScreenLightingComputeWGSL,
  SCREEN_LIGHTING_BLUR_WGSL,
  createScreenLightingApplyWGSL,
} from '../js/wgsl/screen-lighting.js';
import { GPU_PASS_NAMES, PRIMARY_GPU_PASS_NAMES } from '../js/profiler.js';

globalThis.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
globalThis.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };

function fakeDevice() {
  const buffers = [];
  const textures = [];
  return {
    buffers,
    textures,
    createBuffer(desc) {
      const b = { ...desc, destroyed: false, destroy() { this.destroyed = true; } };
      buffers.push(b);
      return b;
    },
    createTexture(desc) {
      const t = { ...desc, destroyed: false, createView() { return { texture: t }; }, destroy() { this.destroyed = true; } };
      textures.push(t);
      return t;
    },
    createSampler(desc) { return { ...desc }; },
    createShaderModule(desc) { return { ...desc }; },
    createComputePipelineAsync() { return Promise.resolve({ getBindGroupLayout() { return {}; } }); },
    createBindGroup(desc) { return { ...desc }; },
    queue: { writeBuffer() {} },
  };
}

test('Pillar 1: 2-cascade land shadows achieve sub-6cm/texel near resolution and skip near pass at high altitude', () => {
  assert.ok(LAND_SHADOW_NEAR_RADIUS <= 45, `near radius ${LAND_SHADOW_NEAR_RADIUS} m stays tight for high texel density`);
  assert.ok(LAND_SHADOW_NEAR_MAX_CAM_DIST >= 120);
  const device = fakeDevice();
  const shadows = createLandShadows(device, LAND_SHADOW_RESOLUTION);
  assert.equal(shadows.nearResolution, 1536);
  const camLow = { x: 120, y: 12, z: -80, forward: [0, 0, -1] };
  const sun = [0.5, 0.7, 0.5];
  shadows.update(camLow, 8, sun, 185, true, () => 8);
  assert.equal(shadows.data[19], 1, 'far cascade enabled');
  assert.equal(shadows.nearData[19], 1, 'near cascade enabled near ground');
  assert.equal(shadows.nearData[26], 0, 'near cascade marked for PCSS blocker search');
  assert.ok(shadows.nearData[24] <= 0.06, `near cascade texel width ${shadows.nearData[24].toFixed(4)} m should be <= 6 cm`);

  const camHigh = { x: 120, y: 240, z: -80, forward: [0, 0, -1] };
  shadows.update(camHigh, 8, sun, 185, true, () => 8);
  assert.equal(shadows.data[19], 1, 'far cascade still active at high altitude');
  assert.equal(shadows.nearData[19], 0, 'near cascade skipped when high above ground');

  const copies = [];
  const passes = [];
  const fakeEncoder = {
    copyBufferToBuffer(src, srcOff, dst, dstOff, size) { copies.push({ src, dst, size }); },
    beginRenderPass(desc) { passes.push(desc.label); return { end() {} }; },
    beginComputePass(desc) { return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }; },
  };
  shadows.update(camLow, 8, sun, 185, true, () => 8);
  shadows.encode(fakeEncoder, null, () => {});
  assert.deepEqual(passes, ['land near solid shadows', 'land solid shadows']);
  assert.equal(copies.length, 2, 'copies nearUniform then farUniform into active caster uniform');
  assert.equal(copies[0].src, shadows.nearUniform);
  assert.equal(copies[0].dst, shadows.uniform);
  assert.equal(copies[1].src, shadows.farUniform);
  assert.equal(copies[1].dst, shadows.uniform);

  const ids = shadows.terrainResources.map(([id]) => id);
  assert.ok(ids.includes(25) && ids.includes(26), 'terrainResources exposes near cascade uniform (25) and depth map (26)');
  shadows.destroy();
});

test('Pillar 1: terrain shaders declare and sample near PCSS cascade cleanly without discard', () => {
  for (const [name, src] of [['TERRAIN_LAND', TERRAIN_LAND], ['TERRAIN_CITY', TERRAIN_CITY]]) {
    assert.match(src, /@group\(0\)\s*@binding\(25\)\s*var<uniform>\s*landNearSH:ShadowFrame;/, `${name} declares landNearSH`);
    assert.match(src, /@group\(0\)\s*@binding\(26\)\s*var\s+landNearShadow:texture_depth_2d;/, `${name} declares landNearShadow`);
    assert.match(src, /fn landNearShadowSample\(/, `${name} defines landNearShadowSample PCSS`);
    assert.ok(!/\bdiscard\s*;/.test(src), `${name} must contain zero discard statements (AGENTS.md Rule 2)`);
  }
});

test('Pillar 1: screen-lighting GTAO + contact shadows WGSL has zero discard and matches bind-group layout', () => {
  const aoWGSL = createScreenLightingComputeWGSL({ samples: 4 });
  const applyWGSL = createScreenLightingApplyWGSL({ samples: 4 });
  for (const [name, src] of [['ao', aoWGSL], ['blur', SCREEN_LIGHTING_BLUR_WGSL], ['apply', applyWGSL]]) {
    assert.ok(!/\bdiscard\s*;/.test(src), `${name} shader must have zero discard`);
  }
  assert.match(aoWGSL, /fn screenLightingAO\(/);
  assert.match(aoWGSL, /slIntegrateArc\(/);
  assert.match(aoWGSL, /let unocc = max\(slIntegrateArc\(/, 'GTAO normalizes hemisphere integral across view angles');
  assert.match(applyWGSL, /F\.sunDir\.y/, 'apply shader references Frame uniform F so auto layout keeps binding 0');
  assert.match(applyWGSL, /aoBlurTex/, 'apply shader reads bilateral-blurred AO texture');
});

test('Pillar 1: build.mjs and main.js wire screen-lighting and near cascade bind whitelists', () => {
  const buildSrc = fs.readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  const mainSrc = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const forestSrc = fs.readFileSync(new URL('../js/forest-scenery.js', import.meta.url), 'utf8');
  const cardsSrc = fs.readFileSync(new URL('../js/continuum-cards.js', import.meta.url), 'utf8');
  assert.match(buildSrc, /'js\/wgsl\/screen-lighting\.js'/);
  assert.match(buildSrc, /'js\/screen-lighting\.js'/);
  assert.match(mainSrc, /createScreenLighting/);
  assert.match(mainSrc, /screenLighting\.encode\(/);
  assert.match(forestSrc, /25,\s*26/);
  assert.match(cardsSrc, /25,\s*26/);
  for (const passName of ['Land near shadows', 'GTAO + contact shadows', 'GTAO apply']) {
    assert.ok(GPU_PASS_NAMES.includes(passName), `GPU_PASS_NAMES includes ${passName}`);
    assert.ok(PRIMARY_GPU_PASS_NAMES.includes(passName), `PRIMARY_GPU_PASS_NAMES includes ${passName}`);
  }
});
