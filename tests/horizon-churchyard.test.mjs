// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression tests for:
//  1) Smooth atmospheric/aerial perspective across eye-level horizon (dir.y = -cosBeta / 0)
//     so elevated views over mountains, coastal ridges, forests, and open ocean never exhibit
//     a razor-sharp horizontal jump at the skyLUT uv.y = 0.5 boundary.
//  2) Physical upright churchyard gravestones (WORKS_GRAVES) placed cleanly inside every
//     walled churchyard polygon, including parishes with 0 burials in the last 20 sim years.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { CITY_BUILDING_TYPES, CITY_TYPE, CITY_TYPED_FLOATS, compileCityBuildingType } from '../js/old-world-buildings.js';
import { buildCityTypeGeometry } from '../js/coastal-world.js';
import { layBoardCountry } from '../js/old-world-board.js';

test('WORKS_GRAVES builds upright physical gravestones (>1.0 m tall) on deep hillside plinths', () => {
  const spec = CITY_BUILDING_TYPES[CITY_TYPE.GRAVES];
  const g = compileCityBuildingType(CITY_TYPE.GRAVES, buildCityTypeGeometry);
  assert.ok(g.triangles >= 200, `expected rich carved gravestone mesh, got ${g.triangles} tris`);
  assert.ok(new Set(g.parts).size >= 15, 'distinct headstones, table tomb, and stone cross parts');
  assert.ok(spec.height >= 1.4, `expected upright monuments >= 1.4 m tall, got ${spec.height}`);
  assert.ok(spec.foundationDepth >= 0.7, `expected deep hillside plinth >= 0.7 m, got ${spec.foundationDepth}`);
});

test('every walled churchyard receives aligned gravestones even when recent 20-year burial count is zero', () => {
  const baked = JSON.parse(fs.readFileSync('assets/boards/funchal-1550.json', 'utf8'));
  const region = { ...baked.region };
  const port = { center: { x: region.x, z: region.z }, instances: [], waterfront: [] };
  const { plan } = layBoardCountry({
    baked,
    region,
    grid: 513,
    heightAt: () => 18.0,
    port,
    wet: () => false,
    LAND: {},
    fieldAt: () => 0,
    distanceTo: () => 50,
  });
  // Funchal 1550 has 5 walled churchyards (3 of which have yard.graves === 0) plus unwalled parish churches.
  let graveCount = 0;
  for (let i = 0; i < plan.typedTypes.length; i++) if (plan.typedTypes[i] === CITY_TYPE.GRAVES) graveCount++;
  assert.ok(graveCount >= 12, `expected >= 12 churchyard grave plots across Funchal's 5 yards + churches, got ${graveCount}`);
  // Check that every yard with graves === 0 in the source board got >= 1 grave plot within its footprint.
  const ox = region.x, oz = region.z;
  const zeroYards = baked.board.works.yards.filter((y) => !(y.graves > 0));
  assert.ok(zeroYards.length >= 2, 'test fixture contains zero-recent-burial churchyards');
  for (const yard of zeroYards) {
    let cx = 0, cz = 0;
    const m = yard.points.length / 2;
    for (let k = 0; k < m; k++) { cx += ox + yard.points[k * 2]; cz += oz + yard.points[k * 2 + 1]; }
    cx /= m; cz /= m;
    let near = 0;
    for (let i = 0; i < plan.typedTypes.length; i++) {
      if (plan.typedTypes[i] !== CITY_TYPE.GRAVES) continue;
      const gx = plan.typed[i * CITY_TYPED_FLOATS], gz = plan.typed[i * CITY_TYPED_FLOATS + 2];
      if (Math.hypot(gx - cx, gz - cz) < 10) near++;
    }
    assert.ok(near >= 1, `walled churchyard at (${cx.toFixed(1)}, ${cz.toFixed(1)}) with 0 recent burials must still hold gravestones`);
  }
});

test('surfaceAirCore and SKY_BG are C-continuous across the eye-level horizon on real WebGPU', { timeout: 180000 }, async () => {
  const server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    const args = process.env.WEBGPU_BACKEND === 'metal'
      ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog']
      : ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog'];
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true, args });
    const page = await browser.newPage();
    await page.route('**/__horizon-seam', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`http://127.0.0.1:${server.address().port}/__horizon-seam`);

    const res = await page.evaluate(async () => {
      const { FRAME_WGSL, ATMO_CORE_WGSL, SKY_W, SKY_H } = await import('/js/wgsl/common.js');
      const { TRANS_LUT, MS_LUT, SKYVIEW_LUT, SKY_RENDER_FUNCS } = await import('/js/wgsl/sky.js');
      const { withCelestialFrame, CELESTIAL_FRAME_BYTES } = await import('/js/wgsl/celestial.js');
      const device = await (await navigator.gpu.requestAdapter()).requestDevice();
      const errors = [];
      device.onuncapturederror = (e) => errors.push(e.error.message);

      const B = GPUBufferUsage, T = GPUTextureUsage;
      const mkPipe = async (code, label) => {
        const module = device.createShaderModule({ code, label });
        errors.push(...(await module.getCompilationInfo()).messages.filter((m) => m.type === 'error').map((m) => `${label}: ${m.message}`));
        return device.createComputePipelineAsync({ label, layout: 'auto', compute: { module, entryPoint: 'main' } });
      };
      const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
      const atmoBuf = device.createBuffer({ size: 16, usage: B.UNIFORM | B.COPY_DST });
      device.queue.writeBuffer(atmoBuf, 0, new Float32Array([1.8, 0, 0, 0]));
      const frameData = new Float32Array(CELESTIAL_FRAME_BYTES / 4);
      // Elevated camera at y = 120 m (cam altitude = 0.12 km -> planet horizon -cosBeta = -0.00614)
      frameData.set([0, 120, 0, 0], 16);
      frameData.set([0.4, 0.45, -0.798, 14.0], 32);
      frameData[72] = 1.8; // haze
      frameData[73] = 0.12; // 120 m altitude km
      frameData[88] = (5.802e-3 + 4.40e-3 * 1.8) * 1e-3;
      frameData[89] = (13.558e-3 + 4.40e-3 * 1.8) * 1e-3;
      frameData[90] = (33.1e-3 + 4.40e-3 * 1.8) * 1e-3;
      frameData[91] = 3.2e-5;
      const frameBuf = device.createBuffer({ size: CELESTIAL_FRAME_BYTES, usage: B.UNIFORM | B.COPY_DST });
      device.queue.writeBuffer(frameBuf, 0, frameData);

      const transTex = device.createTexture({ size: [256, 64], format: 'rgba16float', usage: T.STORAGE_BINDING | T.TEXTURE_BINDING });
      const msTex = device.createTexture({ size: [32, 32], format: 'rgba16float', usage: T.STORAGE_BINDING | T.TEXTURE_BINDING });
      const skyTex = device.createTexture({ size: [SKY_W, SKY_H], format: 'rgba16float', usage: T.STORAGE_BINDING | T.TEXTURE_BINDING });

      const transPipe = await mkPipe(TRANS_LUT, 'trans');
      const msPipe = await mkPipe(MS_LUT, 'ms');
      const skyPipe = await mkPipe(withCelestialFrame(SKYVIEW_LUT), 'skyview');

      // Sample 41 vertical rays across a mountain at 6 km spanning dir.y in [-0.04, +0.04]
      // PLUS compare ocean horizon (dir.y = -0.0005, d = 160 km) against sky dome (dir.y = +0.0005).
      const N = 43;
      const outBuf = device.createBuffer({ size: N * 16, usage: B.STORAGE | B.COPY_SRC });
      const readBuf = device.createBuffer({ size: N * 16, usage: B.COPY_DST | B.MAP_READ });
      const probeCode = withCelestialFrame(FRAME_WGSL + ATMO_CORE_WGSL + `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var<storage, read_write> out: array<vec4f>;
` + SKY_RENDER_FUNCS + `
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= ${N}u) { return; }
  if (i < 41u) {
    let dy = -0.04 + f32(i) * 0.002;
    let dir = normalize(vec3f(0.0, dy, -1.0));
    let world = F.camPos.xyz + dir * 6000.0;
    let col = surfaceAir(vec3f(0.18, 0.14, 0.10), world);
    out[i] = vec4f(col, dy);
  } else if (i == 41u) {
    // Far ocean pixel just below horizon (d = 160 km)
    let dir = normalize(vec3f(0.0, -0.00075, -1.0));
    let world = F.camPos.xyz + dir * 160000.0;
    out[i] = vec4f(surfaceAir(vec3f(0.02, 0.05, 0.10), world), -0.00075);
  } else {
    // Sky dome pixel just above horizon
    let dir = normalize(vec3f(0.0, 0.00075, -1.0));
    out[i] = vec4f(skyAtmo(skyHorizonDir(dir)), 0.00075);
  }
}`);
      const probePipe = await mkPipe(probeCode, 'horizon-probe');

      const bg = (p, entries) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: entries.map((resource, binding) => ({ binding, resource })) });
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(transPipe);
      pass.setBindGroup(0, bg(transPipe, [{ buffer: atmoBuf }, transTex.createView()]));
      pass.dispatchWorkgroups(32, 8);
      pass.setPipeline(msPipe);
      pass.setBindGroup(0, bg(msPipe, [{ buffer: atmoBuf }, transTex.createView(), sampler, msTex.createView()]));
      pass.dispatchWorkgroups(4, 4);
      pass.setPipeline(skyPipe);
      pass.setBindGroup(0, bg(skyPipe, [{ buffer: frameBuf }, transTex.createView(), msTex.createView(), sampler, skyTex.createView()]));
      pass.dispatchWorkgroups(Math.ceil(SKY_W / 8), Math.ceil(SKY_H / 8));
      pass.setPipeline(probePipe);
      pass.setBindGroup(0, bg(probePipe, [{ buffer: frameBuf }, transTex.createView(), skyTex.createView(), sampler, { buffer: outBuf }]));
      pass.dispatchWorkgroups(1);
      pass.end();
      enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, N * 16);
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const data = Array.from(new Float32Array(readBuf.getMappedRange()));
      readBuf.unmap();
      device.destroy();
      return { errors, data };
    });

    assert.deepEqual(res.errors, []);
    const luma = (i) => 0.2126 * res.data[i * 4] + 0.7152 * res.data[i * 4 + 1] + 0.0722 * res.data[i * 4 + 2];
    let maxStepFrac = 0, worstDy = 0;
    // Check across dir.y in [-0.014, +0.036] (spanning the planet horizon -cosBeta = -0.0061 and eye-level 0.0
    // on a mountainside above sea level, where the old skyLUT split caused an >80% step discontinuity).
    for (let i = 14; i < 40; i++) {
      const a = luma(i - 1), b = luma(i);
      const frac = Math.abs(b - a) / Math.max(a, b, 1e-4);
      if (frac > maxStepFrac) { maxStepFrac = frac; worstDy = res.data[i * 4 + 3]; }
    }
    assert.ok(maxStepFrac < 0.03, `mountain aerial haze must be smooth across dir.y=-cosBeta..+0.04, got ${(maxStepFrac * 100).toFixed(2)}% step at dy=${worstDy.toFixed(4)}`);

    // Ocean horizon pixel just below dir.y = 0 must match SKY_BG pixel just above dir.y = 0 closely!
    const sea = res.data.slice(41 * 4, 41 * 4 + 3);
    const sky = res.data.slice(42 * 4, 42 * 4 + 3);
    for (let c = 0; c < 3; c++) {
      const rel = Math.abs(sea[c] - sky[c]) / Math.max(sky[c], 1e-4);
      assert.ok(rel < 0.03, `far ocean channel ${c} (${sea[c].toFixed(4)}) must converge smoothly to sky horizon (${sky[c].toFixed(4)}), diff ${(rel * 100).toFixed(2)}%`);
    }
  } finally {
    await browser?.close();
    server.close();
  }
});
