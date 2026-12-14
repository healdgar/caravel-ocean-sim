import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { oceanCDLODBaseRange, OCEAN_CDLOD_WGSL } from '../js/ocean-cdlod.js';

test('oceanCDLODBaseRange scales smoothly by screen height, FOV, and shared continuum pixel error with no discrete switches', () => {
  const base1117 = oceanCDLODBaseRange({ baseRange: 16, screenHeight: 1117, fovY: Math.PI / 3, pixelError: 1.5 });
  assert.ok(Math.abs(base1117 - 16.0) < 0.05, `expected ~16.0 at 1117px 60deg 1.5px, got ${base1117}`);

  const halfRes = oceanCDLODBaseRange({ baseRange: 16, screenHeight: 558, fovY: Math.PI / 3, pixelError: 1.5 });
  assert.ok(Math.abs(halfRes - 8.0) < 0.05, `expected ~8.0 at half resolution, got ${halfRes}`);

  // Continuous monotone decrease as pixelError increases from 1.5 to 9.0 (zero discrete minOceanLod jumps)
  let prev = Infinity;
  for (let px = 1.5; px <= 9.0; px += 0.25) {
    const r = oceanCDLODBaseRange({ baseRange: 16, screenHeight: 1117, fovY: Math.PI / 3, pixelError: px });
    assert.ok(r <= prev + 1e-9, `must be monotone non-increasing at px=${px}`);
    if (prev < Infinity) assert.ok(prev - r < 3.0, `no abrupt jump at px=${px}: ${prev} -> ${r}`);
    prev = r;
  }

  // Spyglass zoom (narrow FOV) raises baseRange smoothly
  const spyglass = oceanCDLODBaseRange({ baseRange: 16, screenHeight: 1117, fovY: (18 * Math.PI) / 180, pixelError: 1.5 });
  assert.ok(spyglass > base1117 * 2.5, `spyglass must increase range smoothly, got ${spyglass}`);
});

test('GPU ocean CDLOD compute selects valid crack-free front-to-back patches and writes exact drawIndexedIndirect record', { timeout: 120000 }, async () => {
  const server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const args = process.env.WEBGPU_BACKEND === 'metal'
    ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog']
    : ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true, args });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/robots.txt`);
    const res = await page.evaluate(async (baseUrl) => {
      const { createOceanCDLOD, oceanCDLODBaseRange } = await import(`${baseUrl}js/ocean-cdlod.js`);
      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      device.pushErrorScope('validation');
      const cdlod = createOceanCDLOD({ device, maxNodes: 8192, lods: 17, leaf: 2.0, grid: 32, maxDist: 160000 });

      // Simple perspective viewProj looking along -Z (reverse-Z style rows 3±0, 3±1)
      const fov = Math.PI / 3, aspect = 1728 / 1117;
      const tanY = Math.tan(fov * 0.5), tanX = tanY * aspect;
      const vp = new Float32Array(16);
      vp[0] = 1 / tanX; vp[5] = 1 / tanY; vp[11] = -1; vp[14] = 0.05;

      const runCase = async (pixelError, screenHeight) => {
        const baseRange = oceanCDLODBaseRange({ baseRange: 16, screenHeight, fovY: fov, pixelError });
        cdlod.update({ cam: { x: 12.5, y: 8.0, z: -20.0 }, viewProj: vp, tideY: 0.4, swellHs: 1.2, windSpeed: 8, choppy: 1.1, baseRange, maxNodes: 8192 });
        const enc = device.createCommandEncoder();
        const cp = enc.beginComputePass();
        cdlod.encode(cp);
        cp.end();
        const indRead = device.createBuffer({ size: 20, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const instRead = device.createBuffer({ size: 8192 * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        enc.copyBufferToBuffer(cdlod.indirectBuffer, 0, indRead, 0, 20);
        enc.copyBufferToBuffer(cdlod.instanceBuffer, 0, instRead, 0, 8192 * 16);
        device.queue.submit([enc.finish()]);
        await indRead.mapAsync(GPUMapMode.READ);
        const ind = Array.from(new Uint32Array(indRead.getMappedRange()));
        indRead.unmap(); indRead.destroy();
        await instRead.mapAsync(GPUMapMode.READ);
        const allInst = new Float32Array(instRead.getMappedRange());
        const count = ind[1];
        const lods = [];
        let validSizes = true;
        for (let i = 0; i < count; i++) {
          const size = allInst[i * 4 + 2], lod = allInst[i * 4 + 3];
          lods.push(lod);
          if (Math.abs(size - 2.0 * Math.pow(2, lod)) > 1e-3) validSizes = false;
        }
        instRead.unmap(); instRead.destroy();
        return { baseRange, ind, count, minLod: Math.min(...lods), maxLod: Math.max(...lods), firstLod: lods[0], lastLod: lods[lods.length - 1], validSizes };
      };

      const full = await runCase(1.5, 1117);
      const half = await runCase(1.5, 558);
      const coarse = await runCase(4.5, 1117);
      const err = await device.popErrorScope();
      cdlod.destroy();
      device.destroy();
      return { full, half, coarse, err: err?.message ?? null };
    }, `http://127.0.0.1:${server.address().port}/`);

    assert.equal(res.err, null, 'GPU ocean CDLOD compute must have zero validation errors');
    assert.equal(res.full.ind[0], 32 * 32 * 6, 'indexCount must match GRID*GRID*6');
    assert.ok(res.full.count > 100 && res.full.count < 4000, `reasonable visible node count: ${res.full.count}`);
    assert.equal(res.full.validSizes, true, 'every emitted patch size must match LEAF * 2^lod');
    assert.ok(res.full.firstLod <= res.full.lastLod, `front-to-back reversal: firstLod=${res.full.firstLod} <= lastLod=${res.full.lastLod}`);
    assert.ok(res.half.count < res.full.count, `half-res must select fewer patches (${res.half.count} < ${res.full.count})`);
    assert.ok(res.coarse.count < res.full.count, `higher continuum pixelError must select fewer patches (${res.coarse.count} < ${res.full.count})`);
  } finally {
    await browser?.close();
    server.closeAllConnections?.();
    server.close();
  }
});
