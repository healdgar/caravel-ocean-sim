import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import {
  createWeatherState,
  STORM_WEATHER,
  WARM_FRONT_WEATHER,
  SQUALL_FRONT_WEATHER,
  RAINBOW_SUNSET_WEATHER,
} from '../js/weather-state.js';
import { sampleOceanWeather } from '../js/voyage/ocean-climate.js';

test('weather presets and ocean climate expose structured fronts, upper cloud decks, and storm-anchored lightning', () => {
  assert.equal(WARM_FRONT_WEATHER.frontKind, 1);
  assert.ok(WARM_FRONT_WEATHER.cirrus >= 0.7 && WARM_FRONT_WEATHER.altocumulus >= 0.6);
  assert.equal(SQUALL_FRONT_WEATHER.frontKind, 2);
  assert.ok(SQUALL_FRONT_WEATHER.stormDist >= 15);
  assert.equal(RAINBOW_SUNSET_WEATHER.frontKind, 3);
  assert.ok(RAINBOW_SUNSET_WEATHER.rainbowGain >= 1.0);

  // Storm-anchored lightning strikes cluster inside the active cumulonimbus cell instead of random 0..2pi.
  const w = createWeatherState(() => 0.37);
  const cell = { x: 18000, z: -6000, radiusM: 4000, baseM: 850, slot: 0 };
  let hit = null;
  for (let i = 0; i < 600 && !hit; i++) {
    w.step(1 / 30, SQUALL_FRONT_WEATHER, { x: 0, z: 0 }, 0.2, 1, cell);
    if (w.event) hit = w.event;
  }
  assert.ok(hit, 'expected a storm lightning strike');
  assert.ok(Math.hypot(hit.x - cell.x, hit.z - cell.z) <= cell.radiusM * 0.55,
    `strike (${hit.x}, ${hit.z}) must anchor inside storm cell (${cell.x}, ${cell.z}), r=${cell.radiusM}`);
  assert.equal(hit.height, cell.baseM);

  // Ocean climate derives cirrus, altocumulus, and front fields cleanly across latitudes.
  const midLat = sampleOceanWeather(44, -28, Date.UTC(1550, 9, 15, 12), { seed: 1550 });
  assert.ok(midLat.cirrus > 0 && midLat.cirrus <= 1);
  assert.ok(midLat.altocumulus > 0 && midLat.altocumulus <= 1);
  assert.ok(Number.isInteger(midLat.frontKind) && midLat.frontKind >= 0 && midLat.frontKind <= 3);
  assert.ok(Number.isFinite(midLat.frontStrength) && midLat.frontStrength >= 0 && midLat.frontStrength <= 1);
});

test('GPU weather & optics: curved-Earth twilight afterglow, 22-deg ice halo, directional squall cumulonimbus, and red-shifted sunset rainbow', { timeout: 120000 }, async () => {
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
      const { createVolumetricClouds } = await import(`${baseUrl}js/clouds.js`);
      const { FRAME_WGSL, ATMO_CORE_WGSL } = await import(`${baseUrl}js/wgsl/common.js`);
      const { TRANS_LUT, SKY_RENDER_FUNCS } = await import(`${baseUrl}js/wgsl/sky.js`);
      const { CLOUD_SAMPLE } = await import(`${baseUrl}js/wgsl/clouds.js`);
      const { withCelestialFrame, CELESTIAL_FRAME_BYTES } = await import(`${baseUrl}js/wgsl/celestial.js`);
      const { WARM_FRONT_WEATHER, SQUALL_FRONT_WEATHER, RAINBOW_SUNSET_WEATHER } = await import(`${baseUrl}js/weather-state.js`);

      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      device.pushErrorScope('validation');
      const BU = GPUBufferUsage, TU = GPUTextureUsage;
      const computePipe = async (code, label) => {
        const mod = device.createShaderModule({ code: withCelestialFrame(code), label });
        return device.createComputePipelineAsync({ label, layout: 'auto', compute: { module: mod, entryPoint: 'main' } });
      };

      // Bake real physical Hillaire TRANS_LUT (Rayleigh + Mie + stratospheric ozone Chappuis absorption!).
      const transTex = device.createTexture({ size: [256, 64], format: 'rgba16float', usage: TU.STORAGE_BINDING | TU.TEXTURE_BINDING });
      const skyTex = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
      device.queue.writeTexture({ texture: skyTex }, new Uint16Array([0x2800, 0x2c00, 0x3400, 0x3c00]), { bytesPerRow: 8 }, [1, 1]);
      const atmoBuf = device.createBuffer({ size: 16, usage: BU.UNIFORM | BU.COPY_DST });
      device.queue.writeBuffer(atmoBuf, 0, new Float32Array([1.2, 0, 0, 0]));
      const transPipe = await computePipe(TRANS_LUT, 'trans lut');
      const transBG = device.createBindGroup({
        layout: transPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: atmoBuf } },
          { binding: 1, resource: transTex.createView() },
        ],
      });
      {
        const e = device.createCommandEncoder();
        const p = e.beginComputePass();
        p.setPipeline(transPipe); p.setBindGroup(0, transBG);
        p.dispatchWorkgroups(256 / 8, 64 / 8);
        p.end();
        device.queue.submit([e.finish()]);
      }

      const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
      const frameUBO = device.createBuffer({ size: CELESTIAL_FRAME_BYTES, usage: BU.UNIFORM | BU.COPY_DST });
      const clouds = await createVolumetricClouds({
        device, frameUBO, transView: transTex.createView(), skyView: skyTex.createView(),
        sampler, computePipe, fieldSize: [32, 16, 32],
      });

      // Custom probe compute shader that evaluates marchClouds along arbitrary world ray directions!
      const rayBuf = device.createBuffer({ size: 32 * 16, usage: BU.STORAGE | BU.COPY_DST });
      const outBuf = device.createBuffer({ size: 32 * 16, usage: BU.STORAGE | BU.COPY_SRC });
      const mapBuf = device.createBuffer({ size: 32 * 16, usage: BU.COPY_DST | BU.MAP_READ });
      const probePipe = await computePipe(FRAME_WGSL + ATMO_CORE_WGSL + /* wgsl */ `
        @group(0) @binding(0) var<uniform> F:Frame;
        @group(0) @binding(1) var transLUT:texture_2d<f32>;
        @group(0) @binding(2) var skyLUT:texture_2d<f32>;
        @group(0) @binding(3) var sampC:sampler;
        @group(0) @binding(4) var<storage,read> rays:array<vec4f,32>;
        @group(0) @binding(5) var<storage,read_write> results:array<vec4f,32>;
      ` + SKY_RENDER_FUNCS + CLOUD_SAMPLE + /* wgsl */ `
        @compute @workgroup_size(32) fn main(@builtin(global_invocation_id) id:vec3u) {
          let rd = normalize(rays[id.x].xyz);
          let r = marchClouds(F.camPos.xyz * 0.001, rd, 48u, 0.5, sunIlluminance(), skyAtmo(vec3f(0,1,0)));
          results[id.x] = r.color;
        }
      `, 'weather sky optics probe');
      const probeG0 = device.createBindGroup({
        layout: probePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: frameUBO } },
          { binding: 1, resource: transTex.createView() },
          { binding: 2, resource: skyTex.createView() },
          { binding: 3, resource: sampler },
          { binding: 4, resource: { buffer: rayBuf } },
          { binding: 5, resource: { buffer: outBuf } },
        ],
      });
      const probeG1 = clouds.bindVolume(probePipe, false);

      const frame = new Float32Array(CELESTIAL_FRAME_BYTES / 4);
      frame[0] = frame[5] = frame[10] = frame[15] = 1;
      frame[16] = 0; frame[17] = 10; frame[18] = 0; // cam at 10m
      frame[36] = 64; frame[37] = 64; frame[38] = 1 / 64; frame[39] = 1 / 64;
      frame[56] = 1; frame[57] = 0; frame[58] = 8; // wind
      frame[72] = 1.2; frame[73] = 0.01; // haze, camAltKm

      const f32ToF16 = (v) => {
        if (v <= 0) return 0;
        const e = Math.floor(Math.log2(v));
        const exp = Math.max(0, Math.min(30, e + 15));
        const mant = Math.round((v / Math.pow(2, exp - 15) - 1) * 1024);
        return (exp << 10) | Math.max(0, Math.min(1023, mant));
      };
      async function evalRays(sunElevDeg, sunAzimDeg, settings, rayList, precipType = 0) {
        const se = (sunElevDeg * Math.PI) / 180, sa = (sunAzimDeg * Math.PI) / 180;
        // Scale ambient skyTex realistically with solar elevation (day blue -> dusk indigo -> night dark)
        const day = Math.max(0, Math.min(1, (sunElevDeg + 3) / 15));
        const tw = Math.max(0, Math.min(1, (sunElevDeg + 8) / 8));
        const skyR = 0.0005 + 0.006 * tw + 0.025 * day;
        const skyG = 0.0007 + 0.004 * tw + 0.055 * day;
        const skyB = 0.0014 + 0.011 * tw + 0.220 * day;
        device.queue.writeTexture(
          { texture: skyTex },
          new Uint16Array([f32ToF16(skyR), f32ToF16(skyG), f32ToF16(skyB), 0x3c00]),
          { bytesPerRow: 8 }, [1, 1],
        );
        frame[32] = Math.sin(sa) * Math.cos(se);
        frame[33] = Math.sin(se);
        frame[34] = -Math.cos(sa) * Math.cos(se);
        frame[35] = 14.0;
        frame[70] += 1;
        frame[92] = settings.rain ?? 0; // F.reserved.x
        frame[93] = precipType;        // F.reserved.y (0 = rain, 1 = snow)
        device.queue.writeBuffer(frameUBO, 0, frame);
        clouds.update(frame, { cloudQuality: 0.25, haze: 1.2, ...settings }, 1 / 60);
        const rArr = new Float32Array(32 * 4);
        for (let i = 0; i < rayList.length; i++) {
          rArr[i * 4 + 0] = rayList[i][0];
          rArr[i * 4 + 1] = rayList[i][1];
          rArr[i * 4 + 2] = rayList[i][2];
        }
        device.queue.writeBuffer(rayBuf, 0, rArr);
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        clouds.encode(pass);
        pass.setPipeline(probePipe);
        pass.setBindGroup(0, probeG0);
        pass.setBindGroup(1, probeG1);
        pass.dispatchWorkgroups(1);
        pass.end();
        enc.copyBufferToBuffer(outBuf, 0, mapBuf, 0, 32 * 16);
        device.queue.submit([enc.finish()]);
        await mapBuf.mapAsync(GPUMapMode.READ);
        const vals = Array.from(new Float32Array(mapBuf.getMappedRange()));
        mapBuf.unmap();
        const out = [];
        for (let i = 0; i < rayList.length; i++) out.push(vals.slice(i * 4, i * 4 + 4));
        return out;
      }

      const dirFromAngles = (elevDeg, azimDeg) => {
        const e = (elevDeg * Math.PI) / 180, a = (azimDeg * Math.PI) / 180;
        return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
      };

      // 1. Curved-Earth post-sunset twilight afterglow: sun at -1.8 deg (below sea horizon!),
      // scan 16 rays across the 9.6 km wispy cirrus deck — sunlit cirrus filaments must catch warm coral/crimson light (R >> B),
      // while deep night (-10 deg, past Earth's curved shadow dip) must fall dark.
      const twilightRays = [];
      for (let i = 0; i < 16; i++) twilightRays.push(dirFromAngles(16 + (i % 4) * 5, -24 + Math.floor(i / 4) * 16));
      const twilight = await evalRays(-1.8, 0, { clouds: 0, cirrus: 0.92, altocumulus: 0, frontKind: 0, frontStrength: 0, stormDist: 0 }, twilightRays);
      const deepNight = await evalRays(-10.0, 0, { clouds: 0, cirrus: 0.92, altocumulus: 0, frontKind: 0, frontStrength: 0, stormDist: 0 }, twilightRays);

      // 2. 22-degree hexagonal ice halo in warm-front cirrostratus (sun at elev 25, azim 0).
      // Construct rays at exact spherical angular radius offDeg from sunDir using an orthonormal basis.
      const sun25 = dirFromAngles(25, 0);
      const ringRays = (offDeg) => {
        const s = sun25;
        const r = [1, 0, 0]; // east (orthogonal to azim=0 sun)
        const u = [0, -s[2], s[1]]; // up in sun plane
        const rad = (offDeg * Math.PI) / 180;
        const c = Math.cos(rad), sn = Math.sin(rad);
        return [0, Math.PI * 0.25, -Math.PI * 0.25, Math.PI * 0.5, -Math.PI * 0.5].map((phi) => {
          const cp = Math.cos(phi), sp = Math.sin(phi);
          return [
            s[0] * c + (u[0] * cp + r[0] * sp) * sn,
            s[1] * c + (u[1] * cp + r[1] * sp) * sn,
            s[2] * c + (u[2] * cp + r[2] * sp) * sn,
          ];
        });
      };
      const haloSamples = await evalRays(25, 0, {
        ...WARM_FRONT_WEATHER, clouds: 0, cirrus: 0.98, altocumulus: 0, frontAzim: 0, frontDist: -5,
      }, [...ringRays(15), ...ringRays(22.0), ...ringRays(28)]);

      // 3. Directional squall cumulonimbus asymmetry: storm north (azim 0, dist 18 km, top ~12.8 km -> ~34 deg elev) vs clear south (azim 180).
      const squall = await evalRays(20, 270, {
        ...SQUALL_FRONT_WEATHER, clouds: 0, cirrus: 0, altocumulus: 0, frontAzim: 0, frontDist: 10, stormAzim: 0, stormDist: 18,
      }, [
        dirFromAngles(16, 0),   // center of storm tower (0..12.8 km at 18 km)
        dirFromAngles(30, 0),   // high anvil crown (~10.5 km at 18 km!)
        dirFromAngles(16, 180), // opposite clear sky!
      ]);

      // 4. Physical primary + secondary rainbow, Alexander's dark band, snow suppression, and automatic sunset red-shift!
      // Sun at South (azim 180) => antisolar point is North (azim 0).
      const bowAngles = (sunElev) => [
        dirFromAngles(41.5 - sunElev, 0), // primary bow green/yellow core
        dirFromAngles(42.2 - sunElev, 0), // primary bow red outer caustic
        dirFromAngles(46.0 - sunElev, 0), // Alexander's dark band
        dirFromAngles(51.8 - sunElev, 0), // secondary bow
      ];
      const bowMidday = await evalRays(18, 180, {
        ...RAINBOW_SUNSET_WEATHER, clouds: 0, cirrus: 0, altocumulus: 0, cloudAnvil: 0, stormDist: 0, frontAzim: 0, frontDist: 1.5,
      }, bowAngles(18), 0);
      const bowSunset = await evalRays(1.5, 180, {
        ...RAINBOW_SUNSET_WEATHER, clouds: 0, cirrus: 0, altocumulus: 0, cloudAnvil: 0, stormDist: 0, frontAzim: 0, frontDist: 1.5,
      }, bowAngles(1.5), 0);
      const bowSnow = await evalRays(18, 180, {
        ...RAINBOW_SUNSET_WEATHER, clouds: 0, cirrus: 0, altocumulus: 0, cloudAnvil: 0, stormDist: 0, frontAzim: 0, frontDist: 1.5,
      }, bowAngles(18), 1);

      clouds.destroy();
      const err = await device.popErrorScope();
      return { twilight, deepNight, haloSamples, squall, bowMidday, bowSunset, bowSnow, err: err ? err.message : null };
    }, `http://127.0.0.1:${server.address().port}/`);

    assert.equal(res.err, null, `WebGPU validation error: ${res.err}`);

    // 1. Curved-Earth post-sunset cirrus afterglow at -1.8 deg (warm coral/red-orange, R >> B, non-zero alpha)
    //    vs deep night at -10 deg (Earth's curved shadow extinguishes the 9.6 km cirrus deck).
    const maxTwR = Math.max(...res.twilight.map((c) => c[0]));
    const maxTwB = Math.max(...res.twilight.map((c) => c[2]));
    const maxTwA = Math.max(...res.twilight.map((c) => c[3]));
    const maxNightR = Math.max(...res.deepNight.map((c) => c[0]));
    assert.ok(maxTwA > 0.05 && maxTwR > 0.05, `9.6 km cirrus must stay sunlit past sea-level sunset (-1.8 deg), got ${JSON.stringify(res.twilight)}`);
    assert.ok(maxTwR > maxTwB * 1.6, `curved-Earth twilight cirrus must warm toward red/coral (R > 1.6*B), got R=${maxTwR.toFixed(4)}, B=${maxTwB.toFixed(4)}`);
    assert.ok(maxTwR > maxNightR * 8.0, `9.6 km cirrus at -1.8 deg (R=${maxTwR.toFixed(4)}) must be far brighter than deep-night Earth shadow at -10 deg (R=${maxNightR.toFixed(4)})`);

    // 2. 22-degree ice halo brightness peak over surrounding cirrostratus (mean across each ring).
    const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const meanLuma = (arr) => arr.reduce((s, c) => s + luma(c), 0) / arr.length;
    const h15 = meanLuma(res.haloSamples.slice(0, 5));
    const h22 = meanLuma(res.haloSamples.slice(5, 10));
    const h28 = meanLuma(res.haloSamples.slice(10, 15));
    assert.ok(h22 > h15 * 1.08 && h22 > h28 * 1.08, `22-deg ice halo (${h22.toFixed(4)}) must peak above 15-deg (${h15.toFixed(4)}) and 28-deg (${h28.toFixed(4)})`);

    // 3. Directional cumulonimbus thunderhead tower (>10 km tall) vs clear opposite sky.
    assert.ok(res.squall[0][3] > 0.5, `storm tower core should be optically opaque, got alpha=${res.squall[0][3]}`);
    assert.ok(res.squall[1][3] > 0.2, `cumulonimbus anvil should reach >10 km altitude (30 deg at 18 km), got alpha=${res.squall[1][3]}`);
    assert.equal(res.squall[2][3], 0, `opposite side of cold front should remain clear, got alpha=${res.squall[2][3]}`);

    // 4. Physical primary + secondary rainbow, Alexander's dark band, snow suppression, and automatic sunset red-shift!
    const midPrimary = luma(res.bowMidday[0]);
    const midDark = luma(res.bowMidday[2]);
    const midSecondary = luma(res.bowMidday[3]);
    assert.ok(midPrimary > midDark * 1.6, `primary rainbow (${midPrimary.toFixed(4)}) must shine clearly above Alexander's dark band (${midDark.toFixed(4)})`);
    assert.ok(midSecondary > midDark * 1.05, `secondary rainbow (${midSecondary.toFixed(4)}) must exceed Alexander's dark band (${midDark.toFixed(4)})`);

    // Automatic Rayleigh sunset red-shift: sunset primary rainbow has much higher R/B ratio than midday!
    const midRB = res.bowMidday[0][0] / Math.max(res.bowMidday[0][2], 1e-5);
    const sunRB = res.bowSunset[1][0] / Math.max(res.bowSunset[1][2], 1e-5);
    assert.ok(sunRB > midRB * 2.5, `sunset rainbow must naturally red-shift via atmospheric transmittance: sunset R/B=${sunRB.toFixed(2)} vs midday R/B=${midRB.toFixed(2)}`);

    // Liquid-rain gate: snow must NOT generate a rainbow!
    const snowPrimary = luma(res.bowSnow[0]);
    assert.ok(snowPrimary < midPrimary * 0.45, `snow must suppress liquid-droplet rainbow: snow=${snowPrimary.toFixed(4)} vs rain=${midPrimary.toFixed(4)}`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
});
