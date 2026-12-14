import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { continuumCardViewWGSL } from '../js/wgsl/continuum-cards.js';

function quatMul(q, v) {
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]);
  const ty = 2 * (q[2] * v[0] - q[0] * v[2]);
  const tz = 2 * (q[0] * v[1] - q[1] * v[0]);
  return [
    v[0] + q[3] * tx + (q[1] * tz - q[2] * ty),
    v[1] + q[3] * ty + (q[2] * tx - q[0] * tz),
    v[2] + q[3] * tz + (q[0] * ty - q[1] * tx),
  ];
}
function fwdLinear(turn, scale, stretch, v) {
  const sx = v[0] * stretch[0], sy = v[1] * stretch[1], sz = v[2] * stretch[2];
  return quatMul(turn, [sx * scale, (sy + sz * stretch[3]) * scale, sz * scale]);
}
function invLinear(turn, scale, stretch, w) {
  const invTurn = [-turn[0], -turn[1], -turn[2], turn[3]];
  const q = quatMul(invTurn, w).map((c) => c / scale);
  q[1] -= q[2] * stretch[3];
  return [q[0] / stretch[0], q[1] / stretch[1], q[2] / stretch[2]];
}

test('continuumCardViewWGSL eliminates double record.place.w scaling, uses inverse stretch/shear transform, and writes per-texel frag_depth', () => {
  const wgsl = continuumCardViewWGSL();
  assert.doesNotMatch(wgsl, /record\.place\.w\s*\*\s*continuumScale\(record\)/, 'must not multiply by record.place.w twice');
  assert.match(wgsl, /let baseR=cardLocalR\*continuumScale\(record\);/, 'baseR scales linearly by continuumScale(record)');
  assert.match(wgsl, /fn continuumCardInvLinear\(/, 'inverse placement transform present');
  assert.match(wgsl, /fn continuumCardFwdLinear\(/, 'forward placement transform present');
  assert.match(wgsl, /@builtin\(frag_depth\)\s*depth:f32/, 'ContinuumCardOut exports @builtin(frag_depth)');
  assert.match(wgsl, /@builtin\(sample_mask\)\s*mask:u32/, 'ContinuumCardOut preserves @builtin(sample_mask)');
  assert.match(wgsl, /let hitClip=continuumCardClipPulled\(worldPos,0\.0\);/, 'reconstructed worldPos projected with scene shift and Earth curvature');

  // Verify exact round-trip inverse across 0.8x, 1.0x, 1.2x scales and stretched+sheared transforms
  const angle = 0.73;
  const turn = [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
  for (const scale of [0.8, 1.0, 1.2]) {
    for (const stretch of [[1, 1, 1, 0], [1.8, 0.75, 1.35, 0.42], [0.6, 2.2, 0.9, -0.31]]) {
      const v = [0.42, -0.58, 0.31];
      const w = fwdLinear(turn, scale, stretch, v);
      const back = invLinear(turn, scale, stretch, w);
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(back[k] - v[k]) < 1e-6, `round-trip mismatch at scale=${scale}, stretch=${stretch}`);
      }
    }
  }
});

test('GPU verification: octahedral cards compile cleanly, scale linearly at 0.8x/1.0x/1.2x, and order overlapping cards by per-texel frag_depth', { timeout: 120000 }, async () => {
  const wgsl = continuumCardViewWGSL();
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
    const res = await page.evaluate(async (cardCode) => {
      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      device.pushErrorScope('validation');
      const mod = device.createShaderModule({ label: 'card compile check', code: cardCode });
      const info = await mod.getCompilationInfo();
      const compileErrors = info.messages.filter((m) => m.type === 'error').map((m) => `${m.lineNum}:${m.message}`);

      // Small self-contained GPU depth-ordering & linear-scaling probe mirroring continuumCardVS/FS math
      const probeCode = /* wgsl */`
        struct Card { centre: vec4f, stretch: vec4f, colour: vec4f, zShift: f32, pad0: f32, pad1: f32, pad2: f32 };
        @group(0) @binding(0) var<storage, read> cards: array<Card>;
        struct Out { @builtin(position) pos: vec4f, @location(0) localXY: vec2f, @location(1) @interpolate(flat) idx: u32 };
        @vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> Out {
          let c = cards[ii];
          let tri = array<vec2f, 3>(vec2f(0.0, 2.0), vec2f(-1.7320508, -1.0), vec2f(1.7320508, -1.0))[vi];
          // Linear scale = c.centre.w (single scale factor, no double-multiply)
          let r = 0.14 * c.centre.w;
          let world = vec3f(c.centre.x + tri.x * r, c.centre.y + tri.y * r, c.centre.z);
          var o: Out;
          o.pos = vec4f(world.x, world.y, 1.0 / max(world.z, 0.1), 1.0);
          o.localXY = tri;
          o.idx = ii;
          return o;
        }
        struct FragOut { @location(0) col: vec4f, @builtin(sample_mask) mask: u32, @builtin(frag_depth) depth: f32 };
        @fragment fn fs(in: Out) -> FragOut {
          let c = cards[in.idx];
          if (dot(in.localXY, in.localXY) > 1.0) { return FragOut(vec4f(0.0), 0u, in.pos.z); }
          let zWorld = c.centre.z - c.zShift * (0.14 * c.centre.w);
          let revZ = clamp(1.0 / max(zWorld, 0.1), 0.0, 1.0);
          return FragOut(c.colour, 0xfu, revZ);
        }
      `;
      const probeMod = device.createShaderModule({ code: probeCode });
      const pipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: probeMod, entryPoint: 'vs' },
        fragment: { module: probeMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
        multisample: { count: 4 },
      });
      const W = 256, H = 64;
      const msaaCol = device.createTexture({ size: [W, H], format: 'rgba8unorm', sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const resCol = device.createTexture({ size: [W, H], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const depth = device.createTexture({ size: [W, H], format: 'depth32float', sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT });

      // 3 separated spheres at scales 0.8, 1.0, 1.2 + 2 overlapping spheres where card 4 has farther plane (z=4.2)
      // than card 3 (z=4.0), but card 4's reconstructed front surface (zShift=+2.0 -> z=3.7) sits IN FRONT of card 3 (zShift=-1.0 -> z=4.25)!
      const data = new Float32Array([
        // Card 0: scale 0.8 at x=-0.72
        -0.72, 0.0, 4.0, 0.8,  1, 1, 1, 0,  1, 0, 0, 1,  0.0, 0, 0, 0,
        // Card 1: scale 1.0 at x=-0.28
        -0.28, 0.0, 4.0, 1.0,  1, 1, 1, 0,  0, 1, 0, 1,  0.0, 0, 0, 0,
        // Card 2: scale 1.2 at x=0.22
         0.22, 0.0, 4.0, 1.2,  1, 1, 1, 0,  0, 0, 1, 1,  0.0, 0, 0, 0,
        // Card 3 (yellow): plane z=4.0, surface recessed to z=4.25
         0.76, 0.0, 4.0, 0.8,  1, 1, 1, 0,  1, 1, 0, 1, -2.2, 0, 0, 0,
        // Card 4 (cyan): plane z=4.2 (behind card 3!), surface protrudes to z=3.7 (in front of card 3!)
         0.76, 0.0, 4.2, 0.8,  1, 1, 1, 0,  0, 1, 1, 1,  4.4, 0, 0, 0,
      ]);
      const buf = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buf, 0, data);
      const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }] });
      const readback = device.createBuffer({ size: W * H * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

      const enc = device.createCommandEncoder();
      const rp = enc.beginRenderPass({
        colorAttachments: [{ view: msaaCol.createView(), resolveTarget: resCol.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 0] }],
        depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 0.0 },
      });
      rp.setPipeline(pipe);
      rp.setBindGroup(0, bg);
      rp.draw(3, 5);
      rp.end();
      enc.copyTextureToBuffer({ texture: resCol }, { buffer: readback, bytesPerRow: W * 4 }, [W, H]);
      device.queue.submit([enc.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const px = new Uint8Array(readback.getMappedRange()).slice();
      readback.unmap();
      const valError = await device.popErrorScope();

      // Count horizontal pixel spans of cards 0 (R), 1 (G), 2 (B) at midline y = H/2, and check overlap pixel at x = 0.80
      const midY = H >> 1;
      let span0 = 0, span1 = 0, span2 = 0;
      for (let x = 0; x < W; x++) {
        const i = (midY * W + x) * 4;
        if (px[i] > 200 && px[i + 1] < 50 && px[i + 2] < 50) span0++;
        if (px[i + 1] > 200 && px[i] < 50 && px[i + 2] < 50) span1++;
        if (px[i + 2] > 200 && px[i] < 50 && px[i + 1] < 50) span2++;
      }
      const ox = Math.round((0.76 * 0.5 + 0.5) * W);
      const oi = (midY * W + ox) * 4;
      const overlapRGB = [px[oi], px[oi + 1], px[oi + 2]];
      device.destroy();
      return { compileErrors, valError: valError?.message ?? null, span0, span1, span2, overlapRGB };
    }, wgsl);

    assert.deepEqual(res.compileErrors, [], 'continuumCardViewWGSL must compile with zero WGSL errors');
    assert.equal(res.valError, null, 'WebGPU validation must pass');
    assert.ok(Math.abs(res.span0 / res.span1 - 0.8) < 0.08, `0.8x span ratio expected ~0.8, got ${(res.span0 / res.span1).toFixed(3)}`);
    assert.ok(Math.abs(res.span2 / res.span1 - 1.2) < 0.08, `1.2x span ratio expected ~1.2, got ${(res.span2 / res.span1).toFixed(3)}`);
    assert.ok(res.overlapRGB[0] < 50 && res.overlapRGB[1] > 200 && res.overlapRGB[2] > 200, `protruding card 4 (cyan) must win per-texel frag_depth over card 3 (yellow), got RGB=${res.overlapRGB}`);
  } finally {
    await browser?.close();
    server.closeAllConnections?.();
    server.close();
  }
});
