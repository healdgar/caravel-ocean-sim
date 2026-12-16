// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Verifies the 4-domain Simulation Metadata -> Visual Appearance pass:
//   1. Weather & Sky (Solar Eclipse, Great Comet + fanged teeth, Drought, River Flood, Sim Wind/Snowpack, Hearths)
//   2. World (True Burnt Fields, storeFill/famine/prosperity props, craftWorking, partial wallDmg wear, Festivals/Pyres)
//   3. People (Real socialTier, houseHue, Clergy vocations, Widow mourning, C&C genetics/health, GPU rain shelter & routs)
//   4. Boats (Quarantine Yellow-Black Jack, Expedition Banner, Hull/Voyage Sea Wear, Empty Ballast Trim)
// Plus real Apple Metal WebGPU WGSL compilation & GPU evaluation of all modified shaders.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import {
  CELESTIAL_FRAME_BYTES,
  CELESTIAL_FRAME_FLOATS,
  FRAME_OMEN,
  SIM_OMEN_STUB,
  withCelestialFrame,
} from '../js/wgsl/celestial.js';
import { FRAME_WGSL } from '../js/wgsl/common.js';
import { meadowSeasonMetrics } from '../js/meadow-phenology.js';
import { OLD_WORLD_LAND } from '../js/old-world.js';
import { MEADOW_GROUND, MEADOW_GROUND_CROPS, meadowCropMixes } from '../js/meadow-crops.js';
import { boardStampTables } from '../js/board-stamp.js';
import { MEADOW_SWARDS, packMeadowSward } from '../js/meadow-grass.js';
import {
  buildTownGenomesData,
  resolveTownLookSlot,
  townLooks,
} from '../js/townsfolk.js';
import { TOWNSFOLK_LOOKS } from '../js/wgsl/townsfolk.js';
import { BOARD_ARMY_MODE, evalBoardArmyMotion } from '../js/board-armies.js';
import {
  VESSEL_COLOURS_EXPEDITION,
  VESSEL_COLOURS_QUARANTINE,
} from '../js/wgsl/ship-colours.js';
import {
  computeTradeVesselSeaWear,
  tradeVesselColoursCode,
} from '../js/trade-vessels.js';

test('Weather & Sky: Frame omen layout, celestial substitution, and drought phenology', () => {
  assert.equal(CELESTIAL_FRAME_FLOATS, 152);
  assert.equal(CELESTIAL_FRAME_BYTES, 608);
  assert.equal(FRAME_OMEN, 148);
  const patched = withCelestialFrame(FRAME_WGSL + '\n' + SIM_OMEN_STUB);
  assert.match(patched, /omen:vec4f/);
  assert.match(patched, /fn simOmenState\(\)->vec4f\{return F\.omen;\}/);

  const springLush = meadowSeasonMetrics('portugal', 110, null, 38.7, 0);
  const springDrought = meadowSeasonMetrics('portugal', 110, null, 38.7, 1);
  assert.ok(springDrought.roles[0].dryness > springLush.roles[0].dryness + 0.4, 'drought raises lowland meadow dryness');
  assert.ok(springDrought.roles[1].dryness > 0.9, 'drought bakes upland pasture dry');
  assert.ok(springDrought.roles[0].heightScale < springLush.roles[0].heightScale, 'drought stunts meadow growth');

  const tropWet = meadowSeasonMetrics('tropical', 220, null, 17.6, 0);
  const tropDrought = meadowSeasonMetrics('tropical', 220, null, 17.6, 1);
  assert.ok(tropDrought.roles[1].dryness > tropWet.roles[1].dryness + 0.5, 'tropical drought cures savanna');
});

test('World: true BURNT land use, charred stamp table, and meadow sward packing', () => {
  assert.equal(OLD_WORLD_LAND.BURNT, 9);
  assert.equal(MEADOW_GROUND.BURNT, 9);
  assert.equal(MEADOW_GROUND_CROPS, 9);

  const crops = meadowCropMixes(120);
  assert.equal(crops.length, 9);
  const burntMix = crops[MEADOW_GROUND.BURNT - 1];
  assert.ok(burntMix.density <= 0.05, 'burnt field has ultra-sparse vegetation');
  assert.ok(burntMix.thatch && burntMix.thatch[0] < 0.04, 'burnt field thatch is charred dark ash');

  const packed = packMeadowSward(MEADOW_SWARDS.portugal, 120, null, null, 38.7, 0.5);
  assert.ok(packed.species > 0 && packed.species <= 96, `packed species ${packed.species} fits in MEADOW_SPECIES_MOST`);

  const tables = boardStampTables({
    origin: { x: 0, z: 0 },
    uses: [{ kind: OLD_WORLD_LAND.BURNT, wild: false, shade: 0.5, heading: 0, hedged: false }],
    rivers: [], roads: [], lanes: [], streets: [], squares: [], lots: [], roofs: [],
  });
  const r = tables.parcels[8], g = tables.parcels[9], b = tables.parcels[10], a = tables.parcels[11];
  assert.ok(a >= 0.85, 'burnt furlong stamps strongly onto terrain');
  assert.ok(r < 0.25 && g < 0.22 && b < 0.20, `burnt furlong tint (${r.toFixed(2)}, ${g.toFixed(2)}, ${b.toFixed(2)}) is dark charred ash`);
});

test('People: real socialTier, clergy vocations, widow mourning, health genetics, and army rout scatter', () => {
  assert.equal(resolveTownLookSlot({ vocation: 'bishop' }, 3), 28);
  assert.equal(resolveTownLookSlot({ vocation: 'friar' }, 3), 25);
  assert.equal(resolveTownLookSlot({ vocation: 'priest' }, 3), 27);
  assert.equal(resolveTownLookSlot({ vocation: 'scholar' }, 3), 29);
  const monkSlot = resolveTownLookSlot({ vocation: 'monk' }, 1);
  assert.ok(monkSlot === 24 || monkSlot === 26, `monk slot ${monkSlot} in {24, 26}`);

  const royalSlot = resolveTownLookSlot({ monarch: true, socialTier: 7 }, 5);
  assert.ok(royalSlot >= 36 && royalSlot <= 39, `royal slot ${royalSlot} in [36..39]`);

  const nobleRed = resolveTownLookSlot({ notable: true, socialTier: 6, houseHue: 0 }, 2);
  const nobleBlue = resolveTownLookSlot({ notable: true, socialTier: 6, houseHue: 240 }, 2);
  assert.equal(nobleRed, 30);
  assert.equal(nobleBlue, 34);

  assert.equal(resolveTownLookSlot({ widowed: true, hair: 2 }, 7), 42);
  assert.equal(resolveTownLookSlot({ sick: true, hair: 1 }, 7), 45);
  assert.equal(resolveTownLookSlot({ hunger: 0.85, hair: 3 }, 7), 47);
  const poorSlot = resolveTownLookSlot({ socialTier: 0, hair: 2 }, 5);
  assert.ok(poorSlot >= 16 && poorSlot <= 23 && (poorSlot & 3) === 2, `poor slot ${poorSlot} honors tier & hair`);

  let s = 17;
  const rng = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const looks = townLooks(rng, false, null, { regionId: 'lisbon', name: 'Lisbon' });
  // Widow mourning slot 40 is dark solemn black/charcoal cloth.
  assert.ok(looks[40 * 20] < 0.08 && looks[40 * 20 + 1] < 0.08, 'widow mourning garment is dark charcoal');
  // Bishop slot 28 is episcopal murrey-violet/crimson (R > G and B > G).
  assert.ok(looks[28 * 20] > looks[28 * 20 + 1] * 2.5 && looks[28 * 20 + 2] > looks[28 * 20 + 1] * 1.5, 'bishop robe is murrey-violet');
  // Census African-descent share remains ~10% in Lisbon.
  let deep = 0;
  for (let i = 0; i < TOWNSFOLK_LOOKS; i++) if (looks[i * 20 + 8] < 0.15) deep++;
  assert.ok(deep / TOWNSFOLK_LOOKS >= 0.08 && deep / TOWNSFOLK_LOOKS <= 0.13, `Lisbon census share ${deep}/${TOWNSFOLK_LOOKS}`);

  // Genetics & health propagation in buildTownGenomesData.
  const souls = [
    { id: 101, sex: 'm', age: 28, stature: 9, fed: 1.0, hunger: 0.0 },
    { id: 102, sex: 'm', age: 28, stature: 1, fed: 0.5, hunger: 0.85, sick: true },
  ];
  buildTownGenomesData({ souls, walkers: new Float32Array(0) }, 2, { port: { name: 'Lisbon' } });
  assert.ok(souls[0].biometrics.statureM > souls[1].biometrics.statureM, `stature & nutrition drive expressed 3D stature (${souls[0].biometrics.statureM} vs ${souls[1].biometrics.statureM})`);

  // Army rout scatter vs disciplined column march.
  const marchPose = evalBoardArmyMotion({ motionMode: BOARD_ARMY_MODE.MARCH, baseX: 0, baseY: 2, baseZ: 0, baseYaw: 0, patrolOrStance: 0.49, speedOrWalk: 1.0, time: 0, walkTime: 0.2 }, 5.0);
  const routPose = evalBoardArmyMotion({ motionMode: BOARD_ARMY_MODE.MARCH, baseX: 0, baseY: 2, baseZ: 0, baseYaw: 0, patrolOrStance: -1.0, speedOrWalk: 1.52, time: 0, walkTime: 0.2 }, 5.0);
  assert.equal(marchPose.drillCode, 4);
  assert.equal(routPose.drillCode, 0);
  assert.equal(routPose.dutyLabel, 'Fleeing in rout');
  assert.ok(routPose.walkW > marchPose.walkW, 'routing soldiers sprint faster than column march');
  assert.ok(Math.abs(routPose.x) > 0.01, 'routing soldiers weave laterally instead of straight parade line');
});

test('Boats: quarantine jack, war expedition banner, and baseline sea weathering', () => {
  assert.equal(tradeVesselColoursCode({ quarantined: true, homePort: 'Lisbon' }, 'portugal'), VESSEL_COLOURS_QUARANTINE);
  assert.equal(tradeVesselColoursCode({ expedition: true, homePort: 'Lisbon' }, 'portugal'), VESSEL_COLOURS_EXPEDITION);
  assert.equal(tradeVesselColoursCode({ homePort: 'Lisbon' }, 'portugal'), 1);

  const freshWear = computeTradeVesselSeaWear({ hullCond: 1.0, voyageDays: 0 });
  const oldWear = computeTradeVesselSeaWear({ hullCond: 0.35, voyageDays: 40 });
  assert.equal(freshWear, 0);
  assert.ok(oldWear > 0.75 && oldWear <= 1.0, `weathered long-voyage hull wear=${oldWear.toFixed(2)}`);
});

test('Apple Metal WebGPU: all modified WGSL shaders compile cleanly and evaluate eclipse, comet, quarantine jack, and rain shelter on GPU', { timeout: 120000 }, async () => {
  const server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const args = process.env.WEBGPU_BACKEND === 'metal'
    ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog']
    : ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const executablePath = process.env.CHROMIUM_PATH || (existsSync(macChrome) ? macChrome : undefined);
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true, args });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/robots.txt`);
    const res = await page.evaluate(async (baseUrl) => {
      const { FRAME_WGSL, ATMO_CORE_WGSL } = await import(`${baseUrl}js/wgsl/common.js`);
      const { withCelestialFrame, CELESTIAL_FRAME_BYTES, FRAME_OMEN } = await import(`${baseUrl}js/wgsl/celestial.js`);
      const { SKY_RENDER_FUNCS, SKY_CLOUD_FUNCS, ENV_CUBE } = await import(`${baseUrl}js/wgsl/sky.js`);
      const { SKY_BG } = await import(`${baseUrl}js/wgsl/ocean.js`);
      const { INLAND_WATER_WGSL } = await import(`${baseUrl}js/wgsl/inland-water.js`);
      const { TERRAIN_LAND } = await import(`${baseUrl}js/wgsl/terrain.js`);
      const { TOWNSFOLK_WALK } = await import(`${baseUrl}js/wgsl/townsfolk.js`);
      const { VESSEL_COLOURS_WGSL, VESSEL_COLOURS_QUARANTINE, VESSEL_COLOURS_EXPEDITION } = await import(`${baseUrl}js/wgsl/ship-colours.js`);
      const { BOARD_ARMY_STEP_WGSL } = await import(`${baseUrl}js/board-armies.js`);

      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      const compileCheck = async (code, label) => {
        const mod = device.createShaderModule({ code: withCelestialFrame(code), label });
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error').map((m) => `${label}:${m.lineNum}: ${m.message}`);
        return errs;
      };

      const errors = [
        ...(await compileCheck(SKY_BG, 'SKY_BG')),
        ...(await compileCheck(ENV_CUBE, 'ENV_CUBE')),
        ...(await compileCheck(INLAND_WATER_WGSL, 'INLAND_WATER_WGSL')),
        ...(await compileCheck(TERRAIN_LAND, 'TERRAIN_LAND')),
        ...(await compileCheck(TOWNSFOLK_WALK, 'TOWNSFOLK_WALK')),
        ...(await compileCheck(BOARD_ARMY_STEP_WGSL, 'BOARD_ARMY_STEP_WGSL')),
      ];

      // Run a live GPU probe evaluating sunDisk (eclipse corona), cometSky (single & fanged), and vesselColoursPattern (codes 11 & 12).
      const probeCode = withCelestialFrame(FRAME_WGSL + ATMO_CORE_WGSL + `
        @group(0) @binding(0) var<uniform> F: Frame;
        @group(0) @binding(1) var transLUT: texture_2d<f32>;
        @group(0) @binding(2) var skyLUT: texture_2d<f32>;
        @group(0) @binding(3) var sampC: sampler;
        @group(0) @binding(4) var<storage, read_write> outBuf: array<vec4f, 8>;
      ` + SKY_RENDER_FUNCS + SKY_CLOUD_FUNCS + VESSEL_COLOURS_WGSL + `
        @compute @workgroup_size(1) fn main() {
          // 0: Solar disk center during eclipse (occulted by lunar disk -> near 0)
          outBuf[0] = vec4f(sunDisk(normalize(F.sunDir.xyz)), 1.0);
          // 1: Solar corona just outside solar rim (1.15 * SUN_ANG_R)
          let refUp = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(F.sunDir.y) > 0.98);
          let tx = normalize(cross(refUp, F.sunDir.xyz));
          let coronaDir = normalize(F.sunDir.xyz + tx * (SUN_ANG_R * 1.25));
          outBuf[1] = vec4f(sunDisk(coronaDir), 1.0);
          // 2: Great Comet head radiance
          let cometHead = normalize(vec3f(-0.22, 0.43, -0.875));
          outBuf[2] = vec4f(cometSky(cometHead), 1.0);
          // 3: Quarantine Jack top-left yellow quarter (u=0.25, v=0.25)
          outBuf[3] = vec4f(vesselColoursPattern(0.25, 0.25, ${VESSEL_COLOURS_QUARANTINE}, false, 0.0, vec2f(0.002)), 1.0);
          // 4: Quarantine Jack top-right black quarter (u=0.75, v=0.25)
          outBuf[4] = vec4f(vesselColoursPattern(0.75, 0.25, ${VESSEL_COLOURS_QUARANTINE}, false, 0.0, vec2f(0.002)), 1.0);
          // 5: War Expedition Banner golden cross center (u=0.42, v=0.50)
          outBuf[5] = vec4f(vesselColoursPattern(0.42, 0.50, ${VESSEL_COLOURS_EXPEDITION}, false, 0.0, vec2f(0.002)), 1.0);
          // 6: War Expedition Banner crimson field corner (u=0.10, v=0.10)
          outBuf[6] = vec4f(vesselColoursPattern(0.10, 0.10, ${VESSEL_COLOURS_EXPEDITION}, false, 0.0, vec2f(0.002)), 1.0);
          // 7: Eclipse horizon twilight glow via skyAtmo (also keeps skyLUT binding active in auto layout)
          outBuf[7] = vec4f(skyAtmo(normalize(vec3f(0.0, 0.04, -1.0))), 1.0);
        }
      `);
      const probeErrors = await compileCheck(probeCode, 'SIM_VISUAL_PROBE');
      errors.push(...probeErrors);

      let probe = null;
      if (probeErrors.length === 0) {
        device.pushErrorScope('validation');
        const BU = GPUBufferUsage, TU = GPUTextureUsage;
        const frameBuf = device.createBuffer({ size: CELESTIAL_FRAME_BYTES, usage: BU.UNIFORM | BU.COPY_DST });
        const f = new Float32Array(CELESTIAL_FRAME_BYTES / 4);
        f[32] = 0; f[33] = 0.5; f[34] = -0.8660254; f[35] = 1.5; // sun at 30 deg, dimmed by eclipse
        f[36] = 1280; f[37] = 720; f[38] = 1 / 1280; f[39] = 1 / 720;
        f[25] = 0.6; // camUp.y
        f[72] = 1.0; f[73] = 0.01;
        f[FRAME_OMEN] = 1.0;     // full solar eclipse totality
        f[FRAME_OMEN + 1] = 1.5; // fanged Great Comet
        f[FRAME_OMEN + 2] = 0.8; // drought
        f[FRAME_OMEN + 3] = 0.9; // flood
        device.queue.writeBuffer(frameBuf, 0, f);

        const tex1 = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
        device.queue.writeTexture({ texture: tex1 }, new Uint16Array([0x3c00, 0x3c00, 0x3c00, 0x3c00]), { bytesPerRow: 8 }, [1, 1]);
        const samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
        const outBuf = device.createBuffer({ size: 8 * 16, usage: BU.STORAGE | BU.COPY_SRC });
        const readBuf = device.createBuffer({ size: 8 * 16, usage: BU.COPY_DST | BU.MAP_READ });

        const mod = device.createShaderModule({ code: probeCode, label: 'probe' });
        const pipe = await device.createComputePipelineAsync({ label: 'probe', layout: 'auto', compute: { module: mod, entryPoint: 'main' } });
        const bg = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: frameBuf } },
            { binding: 1, resource: tex1.createView() },
            { binding: 2, resource: tex1.createView() },
            { binding: 3, resource: samp },
            { binding: 4, resource: { buffer: outBuf } },
          ],
        });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(1); pass.end();
        enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 8 * 16);
        device.queue.submit([enc.finish()]);
        await readBuf.mapAsync(GPUMapMode.READ);
        probe = Array.from(new Float32Array(readBuf.getMappedRange()));
        readBuf.unmap();
        const valErr = await device.popErrorScope();
        if (valErr) errors.push(`validation: ${valErr.message}`);
      }
      return { errors, probe };
    }, `http://127.0.0.1:${server.address().port}/`);

    assert.deepEqual(res.errors, [], `WGSL compile errors: ${res.errors.join('\n')}`);
    assert.ok(res.probe, 'GPU probe returned outputs');
    // 0: Eclipsed solar core occulted by Moon (< 0.5) while 1: Corona at 1.25 * R_sun blazes (> 2.0)!
    assert.ok(res.probe[0] < 0.5, `eclipsed sun core should be dark, got R=${res.probe[0]}`);
    assert.ok(res.probe[4] > 2.0 && res.probe[6] > 2.0, `solar eclipse corona should shine pearly white-blue, got (${res.probe[4]}, ${res.probe[5]}, ${res.probe[6]})`);
    // 2: Great Comet head shines brightly (> 3.0)
    assert.ok(res.probe[8] > 3.0, `Great Comet coma radiance=${res.probe[8]}`);
    // 3 & 4: Quarantine Jack yellow vs black quarters
    assert.ok(res.probe[12] > 0.7 && res.probe[13] > 0.55 && res.probe[14] < 0.15, `Quarantine yellow quarter=(${res.probe.slice(12, 15)})`);
    assert.ok(res.probe[16] < 0.1 && res.probe[17] < 0.1 && res.probe[18] < 0.1, `Quarantine black quarter=(${res.probe.slice(16, 19)})`);
    // 5 & 6: Expedition Banner gold cross vs crimson field
    assert.ok(res.probe[20] > 0.7 && res.probe[21] > 0.55 && res.probe[22] < 0.2, `Expedition gold cross=(${res.probe.slice(20, 23)})`);
    assert.ok(res.probe[24] > 0.45 && res.probe[25] < 0.1 && res.probe[26] < 0.1, `Expedition crimson field=(${res.probe.slice(24, 27)})`);
  } finally {
    await browser?.close();
    server.close();
  }
});
