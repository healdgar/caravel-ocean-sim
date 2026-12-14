import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

test('GPU SSR mip0 preserves nearest MSAA depth for 1-sample thin poles while continuumHiZ stays conservative farthest-depth', { timeout: 120000 }, async () => {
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
      const { WATER_FILTER_HIZ_MIP0 } = await import(`${baseUrl}js/wgsl/ssr.js`);
      const { createContinuumHiZ, continuumHiZView } = await import(`${baseUrl}js/continuum-hiz.js`);
      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      device.pushErrorScope('validation');

      const TU = GPUTextureUsage, BU = GPUBufferUsage;
      // 4x4 4x MSAA depth texture + 4x4 rgba16float HDR texture.
      // Pixel (1,1) gets a 1-sample-wide thin dark pole at revZ = 0.001 (linZ = 50.0 m); all other samples/pixels are sky (revZ = 0.0).
      const depthMS = device.createTexture({
        size: [4, 4], format: 'depth32float', sampleCount: 4,
        usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING,
      });
      const colorTex = device.createTexture({
        size: [4, 4], format: 'rgba16float',
        usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING,
      });
      const outTex = device.createTexture({
        size: [2, 2], format: 'rgba16float',
        usage: TU.STORAGE_BINDING | TU.COPY_SRC,
      });

      const poleDepthMod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
            // Cover pixel (1,1) in a 4x4 viewport: NDC x in [-0.5, 0.0], y in [0.0, 0.5]
            let p = array<vec2f, 3>(vec2f(-0.5, 0.5), vec2f(0.0, 0.5), vec2f(-0.5, 0.0));
            let q = array<vec2f, 3>(vec2f(0.0, 0.5), vec2f(0.0, 0.0), vec2f(-0.5, 0.0));
            let xy = select(p[i], q[i - 3u], i >= 3u);
            return vec4f(xy, 0.001, 1.0);
          }
          struct FragOut { @builtin(sample_mask) mask: u32 };
          @fragment fn fs() -> FragOut { return FragOut(1u); }
        `,
      });
      const poleDepthPipe = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: poleDepthMod, entryPoint: 'vs' },
        fragment: { module: poleDepthMod, entryPoint: 'fs', targets: [] },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
        multisample: { count: 4 },
      });

      const fillColorMod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
            let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
            return vec4f(p[i], 0.0, 1.0);
          }
          @fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
            let px = vec2i(floor(pos.xy));
            if (px.x == 1 && px.y == 1) { return vec4f(0.15, 0.10, 0.06, 1.0); }
            return vec4f(2.0, 2.2, 2.5, 1.0);
          }
        `,
      });
      const fillColorPipe = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: fillColorMod, entryPoint: 'vs' },
        fragment: { module: fillColorMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      });

      const mip0Mod = device.createShaderModule({ code: WATER_FILTER_HIZ_MIP0 });
      const mip0Pipe = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: mip0Mod, entryPoint: 'main' },
      });
      const mip0BG = device.createBindGroup({
        layout: mip0Pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: colorTex.createView() },
          { binding: 1, resource: depthMS.createView() },
          { binding: 2, resource: outTex.createView() },
        ],
      });

      const shader = async (code, label) => device.createShaderModule({ code, label });
      const hiZ = await createContinuumHiZ({ device, shader, samples: 4 });

      const enc = device.createCommandEncoder();
      const dp = enc.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: depthMS.createView(), depthClearValue: 0.0, depthLoadOp: 'clear', depthStoreOp: 'store',
        },
      });
      dp.setPipeline(poleDepthPipe);
      dp.draw(6);
      dp.end();

      const cp = enc.beginRenderPass({
        colorAttachments: [{
          view: colorTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store',
        }],
      });
      cp.setPipeline(fillColorPipe);
      cp.draw(3);
      cp.end();

      const mp = enc.beginComputePass();
      mp.setPipeline(mip0Pipe);
      mp.setBindGroup(0, mip0BG);
      mp.dispatchWorkgroups(1, 1);
      mp.end();

      hiZ.encode(enc, {
        depthView: depthMS.createView(), width: 4, height: 4,
        camPos: [0, 5, 30], camRight: [1, 0, 0], camUp: [0, 1, 0], camFwd: [0, 0, -1],
        projX: 1.73, projY: 1.73, near: 0.05,
      });

      const readOut = device.createBuffer({ size: 512, usage: BU.COPY_DST | BU.MAP_READ });
      enc.copyTextureToBuffer({ texture: outTex }, { buffer: readOut, bytesPerRow: 256 }, [2, 2, 1]);

      // Also read continuumHiZ mip 0 texel (0,0) via tiny compute shader to verify conservative farthest depth stays 0.0.
      const hiZReadBuf = device.createBuffer({ size: 16, usage: BU.STORAGE | BU.COPY_SRC });
      const hiZReadMap = device.createBuffer({ size: 16, usage: BU.COPY_DST | BU.MAP_READ });
      const hiZProbeMod = device.createShaderModule({
        code: /* wgsl */ `
          @group(0) @binding(0) var hz: texture_2d<f32>;
          @group(0) @binding(1) var<storage, read_write> outZ: array<f32, 4>;
          @compute @workgroup_size(1) fn main() {
            outZ[0] = textureLoad(hz, vec2i(0, 0), 0).r;
            outZ[1] = textureLoad(hz, vec2i(1, 0), 0).r;
            outZ[2] = textureLoad(hz, vec2i(0, 1), 0).r;
            outZ[3] = textureLoad(hz, vec2i(1, 1), 0).r;
          }
        `,
      });
      const hiZProbePipe = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: hiZProbeMod, entryPoint: 'main' },
      });
      const hiZProbeBG = device.createBindGroup({
        layout: hiZProbePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: continuumHiZView(device) },
          { binding: 1, resource: { buffer: hiZReadBuf } },
        ],
      });
      const hp = enc.beginComputePass();
      hp.setPipeline(hiZProbePipe);
      hp.setBindGroup(0, hiZProbeBG);
      hp.dispatchWorkgroups(1);
      hp.end();
      enc.copyBufferToBuffer(hiZReadBuf, 0, hiZReadMap, 0, 16);

      device.queue.submit([enc.finish()]);
      await readOut.mapAsync(GPUMapMode.READ);
      await hiZReadMap.mapAsync(GPUMapMode.READ);
      const raw16 = new Uint16Array(readOut.getMappedRange());
      const hiZVals = Array.from(new Float32Array(hiZReadMap.getMappedRange()));
      const f16 = (h) => {
        const s = (h >> 15) & 1, e = (h >> 10) & 31, f = h & 1023;
        if (e === 0) return (s ? -1 : 1) * (f / 1024) * 2 ** -14;
        if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
        return (s ? -1 : 1) * (1 + f / 1024) * 2 ** (e - 15);
      };
      const texel = (x, y) => {
        const base = y * 128 + x * 4;
        return [f16(raw16[base]), f16(raw16[base + 1]), f16(raw16[base + 2]), f16(raw16[base + 3])];
      };
      const poleTile = texel(0, 0);
      const skyTile = texel(1, 1);
      readOut.unmap();
      hiZReadMap.unmap();
      const err = await device.popErrorScope();
      return { poleTile, skyTile, hiZVals, err: err ? err.message : null };
    }, `http://127.0.0.1:${server.address().port}/`);

    assert.equal(res.err, null, `WebGPU validation error: ${res.err}`);
    assert.ok(res.poleTile[3] > 48 && res.poleTile[3] < 52, `SSR mip0 nearest linZ on 1-sample thin pole should be ~50 m, got ${res.poleTile[3]}`);
    assert.ok(res.poleTile[0] < 1.15, `SSR mip0 color on 1-sample thin pole should preserve foreground darkness (<1.15 vs 2.0 sky), got ${res.poleTile[0]}`);
    assert.ok(res.skyTile[3] > 55000, `SSR mip0 pure sky tile should keep ~60000 m sentinel, got ${res.skyTile[3]}`);
    assert.ok(Math.abs(res.skyTile[0] - 2.0) < 0.05 && Math.abs(res.skyTile[2] - 2.5) < 0.05, `pure sky color preserved: ${res.skyTile}`);
    assert.equal(res.hiZVals[0], 0, `continuumHiZ must stay conservative farthest-depth (0.0 for mixed pole+sky tile), got ${res.hiZVals[0]}`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
});

test('GPU TAA reprojects moving rigid vessels under a stationary camera and rejects history on depth disocclusion', { timeout: 120000 }, async () => {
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
      const { createTemporalAA } = await import(`${baseUrl}js/temporal-aa.js`);
      const { CELESTIAL_FRAME_BYTES } = await import(`${baseUrl}js/wgsl/celestial.js`);
      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      device.pushErrorScope('validation');

      const TU = GPUTextureUsage, BU = GPUBufferUsage;
      const W = 32, H = 32;
      const shader = async (code, label) => device.createShaderModule({ code, label });

      const frameUBO = device.createBuffer({ size: CELESTIAL_FRAME_BYTES, usage: BU.UNIFORM | BU.COPY_DST });
      const frameF = new Float32Array(CELESTIAL_FRAME_BYTES / 4);
      const fovY = Math.PI / 3;
      const tanY = Math.tan(fovY * 0.5);
      const projX = 1 / tanY, projY = 1 / tanY, nearZ = 0.05;
      // Camera at (0, 5, 30) looking along (0, 0, -1): view = translate(0, -5, -30).
      // Reverse-Z infinite projection: clip.x = x*projX, clip.y = y*projY, clip.z = nearZ, clip.w = -z_view.
      const viewProj = new Float32Array(16);
      viewProj[0] = projX;
      viewProj[5] = projY;
      viewProj[11] = -1;
      viewProj[14] = nearZ;
      frameF.set(viewProj, 0);
      frameF[16] = 0; frameF[17] = 5; frameF[18] = 30; frameF[19] = 0;
      frameF[20] = tanY; frameF[21] = 0; frameF[22] = 0; // camRight * tanX
      frameF[24] = 0; frameF[25] = tanY; frameF[26] = 0; // camUp * tanY
      frameF[28] = 0; frameF[29] = 0; frameF[30] = -1;   // camFwd
      device.queue.writeBuffer(frameUBO, 0, frameF);

      const hdrTex = device.createTexture({
        size: [W, H], format: 'rgba16float',
        usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING | TU.COPY_SRC | TU.COPY_DST,
      });
      const depthTex = device.createTexture({
        size: [W, H], format: 'depth32float',
        usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING,
      });

      const taa = await createTemporalAA({ device, shader, frameUBO, format: 'rgba16float', samples: 1 });
      taa.sharpness = 0.0; // Isolate pure temporal resolve without RCAS overshoot
      taa.resize({ width: W, height: H, hdrView: hdrTex.createView(), depthView: depthTex.createView() });

      // Also ensure samples: 4 compiles cleanly on Metal WebGPU.
      const taa4 = await createTemporalAA({ device, shader, frameUBO, format: 'rgba16float', samples: 4 });
      taa4.destroy();

      const sceneParams = device.createBuffer({ size: 64, usage: BU.UNIFORM | BU.COPY_DST });
      const sceneMod = device.createShaderModule({
        code: /* wgsl */ `
          struct SP { shipRect: vec4f, shipCol: vec4f, statRect: vec4f, statCol: vec4f };
          @group(0) @binding(0) var<uniform> sp: SP;
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
            let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
            return vec4f(p[i], 0.0, 1.0);
          }
          struct Out { @location(0) col: vec4f, @builtin(frag_depth) d: f32 };
          @fragment fn fs(@builtin(position) pos: vec4f) -> Out {
            let x = pos.x; let y = pos.y;
            if (x >= sp.shipRect.x && x < sp.shipRect.z && y >= sp.shipRect.y && y < sp.shipRect.w) {
              return Out(sp.shipCol, 0.05 / 30.0);
            }
            if (x >= sp.statRect.x && x < sp.statRect.z && y >= sp.statRect.y && y < sp.statRect.w) {
              // 1-pixel checkerboard toggles phase across frames (simulating Halton jitter over fine detail).
              let ix = i32(floor(x)); let iy = i32(floor(y));
              let parity = ((ix + iy + i32(sp.statCol.w)) & 1);
              let r = select(sp.statCol.x, sp.statCol.y, parity == 1);
              return Out(vec4f(r, 0.25, 0.25, 1.0), 0.05 / 30.0);
            }
            return Out(vec4f(0.2, 0.4, 0.8, 1.0), 0.0);
          }
        `,
      });
      const scenePipe = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: sceneMod, entryPoint: 'vs' },
        fragment: { module: sceneMod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
      });
      const sceneBG = device.createBindGroup({
        layout: scenePipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: sceneParams } }],
      });

      const makeHull = (ox) => {
        const d = new Float32Array(24);
        d[0] = 1; d[1] = 0; d[2] = 0;   // right
        d[4] = 0; d[5] = 1; d[6] = 0;   // up
        d[8] = 0; d[9] = 0; d[10] = -1; // fwd
        d[12] = 7.5; d[13] = 12;        // beam, length (matches 8px = 8.66m ship box; keeps static landmark at +11m outside!)
        d[16] = ox; d[17] = 5; d[18] = 0;
        return { id: 'victory-test', hullData: d };
      };
      // World width at z=0 (dist=30) across 32 px is 2*30*tanY = 34.6410 m => 1.08253 m/px.
      const mPerPx = (2 * 30 * tanY) / W;
      const runFrame = (shipX0, shipCol, statCol, vesselOx) => {
        const sp = new Float32Array(16);
        sp.set([shipX0, 12, shipX0 + 8, 20], 0);
        sp.set(shipCol, 4);
        sp.set([24, 24, 30, 30], 8);
        sp.set(statCol, 12);
        device.queue.writeBuffer(sceneParams, 0, sp);
        const enc = device.createCommandEncoder();
        const rp = enc.beginRenderPass({
          colorAttachments: [{ view: hdrTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
          depthStencilAttachment: { view: depthTex.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
        });
        rp.setPipeline(scenePipe);
        rp.setBindGroup(0, sceneBG);
        rp.draw(3);
        rp.end();
        taa.encode(enc, {
          hdrTex, viewProj, camPos: { x: 0, y: 5, z: 30 }, fovY, active: true,
          vessels: [makeHull(vesselOx)],
        });
        device.queue.submit([enc.finish()]);
      };

      // Frame 0: ship spans px [8..16), centered at px 12 -> world x = (12 - 16) * mPerPx.
      // Static checkerboard toggles between 1.0 and 0.6 across frames (phase 0 -> phase 1).
      runFrame(8, [2.0, 1.5, 0.3, 1.0], [1.0, 0.6, 0.0, 0.0], (12 - 16) * mPerPx);
      // Frame 1: ship moves +5 px right to px [13..21) under 100% stationary camera!
      runFrame(13, [1.8, 1.35, 0.27, 1.0], [1.0, 0.6, 0.0, 1.0], (17 - 16) * mPerPx);

      const readBuf = device.createBuffer({ size: H * 256, usage: BU.COPY_DST | BU.MAP_READ });
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: hdrTex }, { buffer: readBuf, bytesPerRow: 256 }, [W, H, 1]);
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const raw16 = new Uint16Array(readBuf.getMappedRange());
      const f16 = (h) => {
        const s = (h >> 15) & 1, e = (h >> 10) & 31, f = h & 1023;
        if (e === 0) return (s ? -1 : 1) * (f / 1024) * 2 ** -14;
        if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
        return (s ? -1 : 1) * (1 + f / 1024) * 2 ** (e - 15);
      };
      const px = (x, y) => {
        const base = y * 128 + x * 4;
        return [f16(raw16[base]), f16(raw16[base + 1]), f16(raw16[base + 2])];
      };
      const vacatedSky = px(10, 15);  // Was gold ship on frame 0, now sky (0.2, 0.4, 0.8) on frame 1!
      const movedShip = px(18, 15);   // Was sky on frame 0, now gold ship (1.8, 1.35, 0.27), reprojects to frame-0 ship (2.0, 1.5, 0.3)!
      const staticObj = px(26, 26);   // Stationary red object (1.0 -> 0.8)
      readBuf.unmap();
      taa.destroy();
      const err = await device.popErrorScope();
      return { vacatedSky, movedShip, staticObj, err: err ? err.message : null };
    }, `http://127.0.0.1:${server.address().port}/`);

    assert.equal(res.err, null, `WebGPU validation error: ${res.err}`);
    // 1. Vacated sky behind moving ship must reject ship history (clean blue sky, zero yellow ghost trail).
    assert.ok(res.vacatedSky[0] < 0.32 && res.vacatedSky[2] > 0.72, `vacated sky behind moving ship must be ghost-free, got ${res.vacatedSky}`);
    // 2. Leading interior of moving ship must reproject onto frame-0 ship (zero blue sky bleed; stays golden ~1.8..2.0).
    assert.ok(res.movedShip[0] > 1.78 && res.movedShip[2] < 0.32, `moving ship must reproject cleanly from previous GPU hull transform, got ${res.movedShip}`);
    // 3. Stationary jittered checkerboard pixel (1.0 -> 0.6) must smoothly blend toward history (>> 0.6, ~0.85..0.95).
    assert.ok(res.staticObj[0] > 0.72 && res.staticObj[0] < 0.99, `stationary pixel must retain temporal accumulation, got ${res.staticObj}`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
});
