// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Verifies GPU-driven military drill, march, and town street patrol across both standing board hosts
// (`js/board-armies.js`) and fort/wall garrisons (`js/crew.js`), plus real Apple Metal WebGPU compute parity
// for `BOARD_ARMY_STEP_WGSL` and 206-bone drill postures (`crewDrillArmAngles` / `crewDrillHandPose`).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { before, after, test } from 'node:test';
import { createDevServer } from '../server.mjs';
import {
  BOARD_ARMY_DRILL_CYCLE_S,
  BOARD_ARMY_MODE,
  BOARD_ARMY_STEP_WGSL,
  evalBoardArmyMotion,
  extractTownPatrolRoutes,
  selectGarrisonDrillLane,
} from '../js/board-armies.js';
import {
  createFortGarrison,
  stepFortGarrison,
} from '../js/crew.js';
import { crewContinuumStandWGSL } from '../js/wgsl/crew-continuum.js';
import { portWorkBuildings, portCircuitBuildings } from '../js/fort-plan.js';

// -----------------------------------------------------------------------------
// 1. Town street patrol extraction & parade drill lane selection
// -----------------------------------------------------------------------------

test('extractTownPatrolRoutes produces dry, obstacle-free, multi-corridor town patrol beats', () => {
  const streets = {
    allWays: [
      // Clean 48 m waterfront street E-W
      { points: [[-20, 40, 4.2], [0, 40, 4.2], [28, 42, 4.2]] },
      // Clean 42 m cobbled N-S avenue 45 m away
      { points: [[35, -18, 3.8], [36, 4, 3.8], [38, 24, 3.8]] },
      // Flooded / river street (must be rejected)
      { points: [[-60, 10, 3.5], [-40, 10, 3.5], [-20, 10, 3.5]] },
      // Blocked street running straight through a solid building (must split / skip blocked section)
      { points: [[-10, -50, 3.5], [10, -50, 3.5], [30, -50, 3.5]] },
    ],
  };
  const routes = extractTownPatrolRoutes({
    streets,
    px: 0,
    pz: 0,
    placeRadius: 65,
    sampleGround: (x, z) => (x < -25 && Math.abs(z - 10) < 4 ? 0.1 : 3.2 + z * 0.02),
    clearOfObstacles: (x, z) => !(Math.abs(z + 50) < 3 && Math.abs(x - 10) < 12),
    inlandWaterAt: (x, z) => (x < -25 && Math.abs(z - 10) < 4 ? { depth: 1.5, surfaceY: 2.0 } : null),
    maxRoutes: 4,
    hostSeed: 7,
  });

  assert.equal(routes.length, 2, `expected 2 clean town patrol corridors, got ${routes.length}`);
  for (const rt of routes) {
    assert.ok(rt.length >= 16, `patrol route length ${rt.length.toFixed(1)} m must be >= 16 m`);
    assert.ok(rt.waypoints.length >= 3 && rt.waypoints.length <= 22, `waypoint count ${rt.waypoints.length} in [3, 22]`);
    assert.equal(rt.waypoints[0].cumDist, 0);
    for (const wp of rt.waypoints) {
      assert.ok(wp.y > 0.55, `patrol waypoint must stay strictly dry (y=${wp.y})`);
    }
  }
  assert.ok(Math.hypot(routes[0].midX - routes[1].midX, routes[0].midZ - routes[1].midZ) >= 24,
    'selected street patrols spread across distinct corridors');
});

test('selectGarrisonDrillLane finds flat dry lane and rejects obstructed directions', () => {
  const lane = selectGarrisonDrillLane({
    cx: 0,
    cz: 0,
    baseYaw: 0,
    cols: 3,
    rows: 2,
    sampleGround: (x, z) => 4.0 + z * 0.04,
    // Block northern (+Z) and eastern (+X) lanes; western/southern lanes remain clear
    clearOfObstacles: (x, z) => !(z > 2.5 || x > 4.0),
  });
  assert.ok(lane, 'should find an open drill lane');
  assert.ok(lane.run >= 6.2, `drill lane run ${lane.run} >= 6.2 m`);
  const fx = Math.sin(lane.yaw), fz = Math.cos(lane.yaw);
  assert.ok(fz <= 0.1 && fx <= 0.1, `drill lane must avoid blocked +Z/+X quadrants (fx=${fx.toFixed(2)}, fz=${fz.toFixed(2)})`);
});

// -----------------------------------------------------------------------------
// 2. Closed-form 36s Tercio Drill, Street Patrol, and Perimeter Sentry evaluation
// -----------------------------------------------------------------------------

test('evalBoardArmyMotion executes full 36s Tercio drill sequence in squad/officer unison', () => {
  const drillRun = 8.4;
  const squadMan = {
    baseX: 10, baseY: 5, baseZ: 20, baseYaw: 0,
    motionMode: BOARD_ARMY_MODE.DRILL, time: 0, walkTime: 0,
    dydx: 0, dydz: 0.05, speedOrWalk: 1.24, patrolOrStance: drillRun,
  };
  const officer = {
    ...squadMan,
    baseX: 13.5,
    motionMode: BOARD_ARMY_MODE.DRILL_OFFICER,
  };

  // Phase 0 (t=3.75s): forward quick-step march in unison
  const m0 = evalBoardArmyMotion(squadMan, 3.75);
  const o0 = evalBoardArmyMotion(officer, 3.75);
  assert.equal(m0.moving, true);
  assert.equal(o0.moving, true);
  assert.ok(Math.abs((m0.z - 20) - drillRun * 0.5) < 0.15, `mid-march z offset ~${(drillRun * 0.5).toFixed(2)}, got ${(m0.z - 20).toFixed(2)}`);
  assert.ok(Math.abs((o0.z - 20) - (m0.z - 20)) < 1e-5, 'officer marches in exact step with squad');
  assert.equal(m0.drillCode, 4, 'squad marches at Shoulder Arms');
  assert.equal(o0.drillCode, 6, 'officer marks drill cadence');

  // Phase 1 (t=9.5s): halt & Present Arms
  const m1 = evalBoardArmyMotion(squadMan, 9.5);
  const o1 = evalBoardArmyMotion(officer, 9.5);
  assert.equal(m1.moving, false);
  assert.ok(Math.abs((m1.z - 20) - drillRun) < 1e-4, 'squad halted at full drillRun');
  assert.equal(m1.drillCode, 5, 'squad executes Present Arms');
  assert.equal(o1.drillCode, 6, 'officer inspects & calls cadence');
  assert.ok(Math.abs(o1.yaw - (-Math.PI * 0.5)) < 1e-3, 'officer turns left toward squad');

  // Phase 2 (t=13.0s): unison Right-Face (+90 deg toward officer)
  const m2 = evalBoardArmyMotion(squadMan, 13.0);
  assert.ok(Math.abs(m2.yaw - Math.PI * 0.5) < 1e-3, 'squad executes crisp Right-Face (+PI/2)');
  assert.equal(m2.drillCode, 4);

  // Phase 3 (t=16.0s): face-to-face Military Brow Salute!
  const m3 = evalBoardArmyMotion(squadMan, 16.0);
  const o3 = evalBoardArmyMotion(officer, 16.0);
  assert.equal(m3.drillCode, 7, 'squad snaps into Military Brow Salute');
  assert.equal(o3.drillCode, 7, 'officer returns Military Brow Salute');
  assert.match(m3.dutyLabel, /Saluting/i);

  // Phase 5 (t=23.25s): counter-march back at yaw = PI
  const m5 = evalBoardArmyMotion(squadMan, 23.25);
  const o5 = evalBoardArmyMotion(officer, 23.25);
  assert.equal(m5.moving, true);
  assert.ok(Math.abs(m5.yaw - Math.PI) < 1e-3, 'counter-march faces rear (PI)');
  assert.ok(Math.abs((m5.z - 20) - drillRun * 0.5) < 0.15, 'counter-march halfway home');
  assert.equal(o5.drillCode, 6);

  // Phase 6 (t=29.5s): back at starting line, About-Face to front & Present Arms
  const m6 = evalBoardArmyMotion(squadMan, 29.5);
  assert.ok(Math.abs(m6.z - 20) < 1e-4, 'returned to exact starting line');
  assert.ok(Math.abs(m6.yaw) < 1e-3, 'faced back to front');
  assert.equal(m6.drillCode, 5, 'Present Arms at start line');

  // Cycle wraps seamlessly at BOARD_ARMY_DRILL_CYCLE_S
  const mWrap = evalBoardArmyMotion(squadMan, BOARD_ARMY_DRILL_CYCLE_S + 3.75);
  assert.ok(Math.abs(mWrap.z - m0.z) < 1e-4);
});

test('evalBoardArmyMotion marches 3-man street patrol squad in disciplined file along corners', () => {
  // L-shaped street: (0,0) -> (20,0) -> (20,20), total length = 40 m
  const wps = new Float32Array([
    0, 3.0, 0, 0,
    10, 3.5, 0, 10,
    20, 4.0, 0, 20,
    20, 4.5, 10, 30,
    20, 5.0, 20, 40,
  ]);
  const makeMan = (slot) => ({
    motionMode: BOARD_ARMY_MODE.PATROL,
    time: 0, walkTime: slot * 0.06, speedOrWalk: 1.25,
    wpStart: 0, wpCount: 5, wpTotalLen: 40, fileSlotDist: slot * 1.68,
  });
  const a0 = evalBoardArmyMotion(makeMan(0), 6.0, wps);
  const a1 = evalBoardArmyMotion(makeMan(1), 6.0, wps);
  const a2 = evalBoardArmyMotion(makeMan(2), 6.0, wps);
  assert.equal(a0.moving, true);
  assert.equal(a0.drillCode, 4);
  const gap01 = Math.hypot(a0.x - a1.x, a0.z - a1.z);
  const gap12 = Math.hypot(a1.x - a2.x, a1.z - a2.z);
  assert.ok(Math.abs(gap01 - 1.68) < 0.05, `squad file gap01 ~1.68 m, got ${gap01.toFixed(2)} m`);
  assert.ok(Math.abs(gap12 - 1.68) < 0.05, `squad file gap12 ~1.68 m, got ${gap12.toFixed(2)} m`);

  // Later in leg: turns north onto second segment (x=20, z>5)
  const north = evalBoardArmyMotion(makeMan(0), 22.0, wps);
  assert.ok(Math.abs(north.x - 20) < 0.05 && north.z > 4, `patrol turned corner onto N-S leg (${north.x.toFixed(1)}, ${north.z.toFixed(1)})`);
  assert.ok(Math.abs(north.yaw) < 0.15, `heading faces +Z north (${north.yaw.toFixed(2)} rad)`);
});

// -----------------------------------------------------------------------------
// 3. Fort ramparts (E-W & diagonal walls), circuit wall patrols, and idle gunners
// -----------------------------------------------------------------------------

test('fort garrison patrols E-W curtain walls, circuit parapets, and idle gun bays with instant combat return', () => {
  // Bastioned fort with guns on N wall and E-W curtain decks (yaw = PI/2 previously froze run=0!).
  const fortWork = {
    kind: 'fort', form: 'bastioned', name: 'Test Castle', x: 0, y: 0, z: 0, turn: 0, w: 36, d: 36,
    outline: [[-18, -18], [18, -18], [18, 18], [-18, 18]],
    guns: [-8, 0, 8].map((gx, i) => ({ x: gx, y: 5, z: -16, nx: 0, nz: -1, wall: 0, on: 0, piece: 1 + i })),
    salients: [],
    gate: { x: 0, z: 18, nx: 0, nz: 1, ux: 1, uz: 0, wall: 2 },
    types: [0, 4],
    bore: { axis: 1.07, muzzle: 1.74, breech: 1.26, calibre: 12 },
  };
  const circuit = {
    kind: 'town', place: 'Lisboa', x: 0, z: 0, types: [0, 0],
    posts: [
      { kind: 'gate-roof', x: 0, y: 8.5, z: 60, nx: 0, nz: 1, ux: 1, uz: 0, run: 3.0, piece: 0 },
      { kind: 'bastion', x: 40, y: 9.0, z: 40, nx: 0.707, nz: 0.707, ux: -0.707, uz: 0.707, run: 2.8, piece: 1 },
    ],
  };
  const port = { center: { x: 0, z: 0 }, reach: 200, works: [fortWork], circuits: [circuit] };
  const works = portWorkBuildings(port);
  // Inject an explicit E-W curtain deck (yaw = Math.PI / 2) to prove E-W walls now patrol!
  works[0].trace.decks = [
    { kind: 'curtain', shape: 'rect', piece: 10, x: 0, z: 10, yaw: Math.PI / 2, x0: -2.2, x1: 2.2, z0: -10, z1: 10, y: 5 },
    { kind: 'platform', shape: 'rect', piece: 0, x: 0, z: -12, yaw: 0, x0: -14, x1: 14, z0: -5, z1: 5, y: 5 },
  ];
  // Attach mock gunnery state for combat snap-back test
  works[0].gunnery = { guns: fortWork.guns.map(() => ({ loading: false, stage: 'idle', dismounted: false })) };
  works[0].damageState = { state: 'intact', craters: [], fires: [] };

  const garrison = createFortGarrison(port);
  const rampartGuard = garrison.soldiers.find((s) => s.stationKind === 'rampart');
  assert.ok(rampartGuard?.routeSeg, 'E-W curtain rampart sentry must receive a 2D routeSeg');
  const segDx = Math.abs(rampartGuard.routeSeg[1][0] - rampartGuard.routeSeg[0][0]);
  assert.ok(segDx >= 3.0, `E-W curtain sentry patrol must span along X (got ${segDx.toFixed(2)} m)`);

  const gunner = garrison.soldiers.find((s) => s.stationKind === 'embrasure' && s.idleSeg);
  assert.ok(gunner, 'idle embrasure gunner should receive an obstacle-cleared battery inspection beat');
  const [gx0, gz0] = gunner.homeGunLxz;

  // Step 8 seconds at peace -> both rampart guard and idle gunner walk & hold Shoulder Arms (drillCode=4)
  let rampartMoved = false, gunnerMoved = false;
  for (let i = 0; i < 160; i++) {
    stepFortGarrison(garrison, 0.05);
    if (Math.hypot(rampartGuard.lx - 0, rampartGuard.lz - 10) > 0.5) rampartMoved = true;
    if (Math.hypot(gunner.lx - gx0, gunner.lz - gz0) > 0.35) gunnerMoved = true;
  }
  assert.ok(rampartMoved, 'E-W curtain rampart guard actually patrols along wall');
  assert.ok(gunnerMoved, 'idle embrasure gunner walks calm inspection beat when at peace');
  assert.equal(rampartGuard.drillCode, 4, 'patrolling rampart guard holds Shoulder Arms posture');

  // Trigger cannon loading -> gunner immediately hurries back to exact homeGunLxz and drops drillCode to 1!
  works[0].gunnery.guns[gunner.gunIndex].loading = true;
  for (let i = 0; i < 80; i++) stepFortGarrison(garrison, 0.05);
  assert.ok(Math.hypot(gunner.lx - gx0, gunner.lz - gz0) < 0.08,
    `gunner must return to gun post on loading (dist=${Math.hypot(gunner.lx - gx0, gunner.lz - gz0).toFixed(2)} m)`);
  assert.equal(gunner.drillCode, 1, 'loading gunner switches from Shoulder Arms to working hand grasp');

  // Verify circuit wall posts patrol too
  const circuitInsts = portCircuitBuildings(port);
  assert.ok(circuitInsts.length === 1);
  const circuitSoldiers = garrison.soldiers.filter((s) => s.buildingPrefabId === 'city_town_wall');
  assert.equal(circuitSoldiers.length, 0, 'unrolled port only mans works unless port.watch roll is present');
  const watchedPort = {
    ...port,
    watch: {
      place: 'Lisboa', day: 0, garrison: 20, militia: 0, captain: null, hosts: [],
      men: Array.from({ length: 20 }, (_, k) => ({ id: 500 + k, name: `Guard ${k}`, sex: 'm', age: 28, role: 'soldier', of: 'watch' })),
    },
  };
  const watchedGarrison = createFortGarrison(watchedPort);
  const gateRoofSentry = watchedGarrison.soldiers.find((s) => s.buildingPrefabId === 'city_town_wall' && s.stationKind === 'gate-roof');
  assert.ok(gateRoofSentry?.routeSeg, 'circuit gate-roof guard receives 2D parapet patrol segment');
  const startLx = gateRoofSentry.lx;
  gateRoofSentry.wait = 0;
  for (let i = 0; i < 40; i++) stepFortGarrison(watchedGarrison, 0.05);
  assert.ok(Math.abs(gateRoofSentry.lx - startLx) > 0.8, 'circuit gate-roof sentry actively patrols parapet');
});

// -----------------------------------------------------------------------------
// 4. Real Apple Metal WebGPU WGSL compilation & GPU compute parity test
// -----------------------------------------------------------------------------

let server, baseUrl, browser;
before(async () => {
  let chromiumMod = null;
  try { ({ chromium: chromiumMod } = await import('playwright')); } catch { chromiumMod = null; }
  if (!chromiumMod) return;
  server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const args = ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'];
  try {
    browser = await chromiumMod.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args });
  } catch {
    browser = await chromiumMod.launch({ channel: 'chrome', args });
  }
});

after(async () => {
  await browser?.close();
  server?.closeAllConnections?.();
  if (server) await new Promise((r) => server.close(r));
});

test('Apple Metal WebGPU compiles BOARD_ARMY_STEP_WGSL + crewContinuumStandWGSL drill poses and matches evalBoardArmyMotion 1:1', { timeout: 60000 }, async (t) => {
  if (!browser) { t.skip('Playwright unavailable'); return; }
  const page = await browser.newPage();
  await page.route('**/__soldier-drill', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  try {
    await page.goto(`${baseUrl}/__soldier-drill`);
    const res = await page.evaluate(async ({ armyWgsl }) => {
      const { crewContinuumStandWGSL } = await import('/js/wgsl/crew-continuum.js');
      const { pruneWGSLFunctions } = await import('/js/wgsl-prune.js');
      const { withCelestialFrame } = await import('/js/wgsl/celestial.js');
      const { withSceneShadowCount } = await import('/js/wgsl/shadows.js');
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return { skipped: 'no webgpu adapter' };
      const device = await adapter.requestDevice({
        requiredLimits: {
          maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
          maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
        },
      });
      const prep = (code) => pruneWGSLFunctions(withCelestialFrame(withSceneShadowCount(code, 1)));
      const checks = [];
      for (const [label, code] of [
        ['BOARD_ARMY_STEP_WGSL', armyWgsl],
        ['crewContinuumStandWGSL(false)', prep(crewContinuumStandWGSL(false))],
        ['crewContinuumStandWGSL(true)', prep(crewContinuumStandWGSL(true))],
      ]) {
        const mod = device.createShaderModule({ label, code });
        const info = await mod.getCompilationInfo();
        checks.push({ label, errs: info.messages.filter((m) => m.type === 'error').map((m) => `${m.lineNum}:${m.message}`) });
      }
      if (checks.some((c) => c.errs.length > 0)) return { checks, gpuSamples: [] };

      // Dispatch BOARD_ARMY_STEP_WGSL on real Metal GPU for 4 representative military roles across 4 timestamps!
      const stepMod = device.createShaderModule({ label: 'army step parity', code: armyWgsl });
      const pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: stepMod, entryPoint: 'main' } });

      // 4 actors: [0]=Street Patrol lead, [1]=Tercio Drill soldier, [2]=Tercio Drill Commander, [3]=Perimeter Sentry
      const seeds = new Float32Array(4 * 16);
      // Actor 0: Patrol (mode=2.0) along 40m L-street
      seeds.set([0, 3, 0, 0, 1.0, 2.0, 0, 0.0, 0, 0, 1.25, 0, 0, 5, 40, 0.0], 0);
      // Actor 1: Drill Squad (mode=1.5), drillRun=8.4
      seeds.set([10, 5, 20, 0, 1.0, 1.5, 0, 0.0, 0, 0.05, 1.24, 8.4, 0, 0, 0, 0], 16);
      // Actor 2: Drill Officer (mode=1.75), drillRun=8.4
      seeds.set([13.5, 5, 20, 0, 1.03, 1.75, 0, 0.0, 0, 0.05, 1.24, 8.4, 0, 0, 0, 0], 32);
      // Actor 3: Perimeter Sentry (mode=0.5), span=8.0
      seeds.set([-5, 4, -10, 0.5, 1.0, 0.5, 0, 0.2, 0.02, 0.01, 1.15, 8.0, 0, 0, 0, 0], 48);

      const waypoints = new Float32Array([
        0, 3.0, 0, 0,
        10, 3.5, 0, 10,
        20, 4.0, 0, 20,
        20, 4.5, 10, 30,
        20, 5.0, 20, 40,
      ]);

      const B = GPUBufferUsage;
      const mk = (data, usage) => {
        const b = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | B.COPY_DST });
        device.queue.writeBuffer(b, 0, data);
        return b;
      };
      const cfgBuf = mk(new Float32Array([0, 30, 30, 4]), B.UNIFORM);
      const durBuf = mk(new Float32Array([60, 40, 0, 0]), B.UNIFORM);
      const seedBuf = mk(seeds, B.STORAGE);
      const actorBuf = mk(new Float32Array(4 * 36), B.STORAGE | B.COPY_SRC);
      const clipBuf = mk(new Float32Array(4 * 4), B.STORAGE | B.COPY_SRC);
      const wpBuf = mk(waypoints, B.STORAGE);
      const actorRead = device.createBuffer({ size: 4 * 36 * 4, usage: B.MAP_READ | B.COPY_DST });
      const clipRead = device.createBuffer({ size: 4 * 4 * 4, usage: B.MAP_READ | B.COPY_DST });

      const bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: cfgBuf } },
          { binding: 1, resource: { buffer: durBuf } },
          { binding: 2, resource: { buffer: seedBuf } },
          { binding: 3, resource: { buffer: actorBuf } },
          { binding: 4, resource: { buffer: clipBuf } },
          { binding: 5, resource: { buffer: wpBuf } },
        ],
      });

      const gpuSamples = [];
      for (const simTime of [3.75, 9.5, 16.0, 23.25]) {
        device.queue.writeBuffer(cfgBuf, 0, new Float32Array([simTime, 30, 30, 4]));
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(1);
        pass.end();
        enc.copyBufferToBuffer(actorBuf, 0, actorRead, 0, 4 * 36 * 4);
        enc.copyBufferToBuffer(clipBuf, 0, clipRead, 0, 4 * 4 * 4);
        device.queue.submit([enc.finish()]);
        await Promise.all([actorRead.mapAsync(GPUMapMode.READ), clipRead.mapAsync(GPUMapMode.READ)]);
        const af = new Float32Array(actorRead.getMappedRange().slice(0));
        const cf = new Float32Array(clipRead.getMappedRange().slice(0));
        actorRead.unmap();
        clipRead.unmap();
        const actors = [];
        for (let i = 0; i < 4; i++) {
          const o = i * 36;
          actors.push({
            x: af[o + 12],
            y: af[o + 13],
            z: af[o + 14],
            yaw: Math.atan2(af[o + 8], af[o + 0]),
            drillCode: af[o + 23],
            walkF: cf[i * 4 + 1],
            walkW: cf[i * 4 + 2],
          });
        }
        gpuSamples.push({ simTime, actors });
      }
      return { checks, gpuSamples };
    }, {
      armyWgsl: BOARD_ARMY_STEP_WGSL,
    });

    if (res.skipped) { t.skip(res.skipped); return; }
    for (const c of res.checks) {
      assert.deepEqual(c.errs, [], `WGSL compile errors in ${c.label}: ${c.errs.join('; ')}`);
    }

    const waypoints = new Float32Array([
      0, 3.0, 0, 0,
      10, 3.5, 0, 10,
      20, 4.0, 0, 20,
      20, 4.5, 10, 30,
      20, 5.0, 20, 40,
    ]);
    const jsActors = [
      { baseX: 0, baseY: 3, baseZ: 0, baseYaw: 0, motionMode: 2.0, time: 0, walkTime: 0, dydx: 0, dydz: 0, speedOrWalk: 1.25, patrolOrStance: 0, wpStart: 0, wpCount: 5, wpTotalLen: 40, fileSlotDist: 0 },
      { baseX: 10, baseY: 5, baseZ: 20, baseYaw: 0, motionMode: 1.5, time: 0, walkTime: 0, dydx: 0, dydz: 0.05, speedOrWalk: 1.24, patrolOrStance: 8.4, wpStart: 0, wpCount: 0, wpTotalLen: 0, fileSlotDist: 0 },
      { baseX: 13.5, baseY: 5, baseZ: 20, baseYaw: 0, motionMode: 1.75, time: 0, walkTime: 0, dydx: 0, dydz: 0.05, speedOrWalk: 1.24, patrolOrStance: 8.4, wpStart: 0, wpCount: 0, wpTotalLen: 0, fileSlotDist: 0 },
      { baseX: -5, baseY: 4, baseZ: -10, baseYaw: 0.5, motionMode: 0.5, time: 0, walkTime: 0.2, dydx: 0.02, dydz: 0.01, speedOrWalk: 1.15, patrolOrStance: 8.0, wpStart: 0, wpCount: 0, wpTotalLen: 0, fileSlotDist: 0 },
    ];

    for (const snap of res.gpuSamples) {
      for (let i = 0; i < 4; i++) {
        const g = snap.actors[i];
        const j = evalBoardArmyMotion(jsActors[i], snap.simTime, waypoints);
        assert.ok(Math.hypot(g.x - j.x, g.y - j.y, g.z - j.z) < 0.01,
          `actor ${i} at t=${snap.simTime}s GPU (${g.x.toFixed(3)},${g.y.toFixed(3)},${g.z.toFixed(3)}) vs JS (${j.x.toFixed(3)},${j.y.toFixed(3)},${j.z.toFixed(3)})`);
        const dyaw = Math.abs(Math.atan2(Math.sin(g.yaw - j.yaw), Math.cos(g.yaw - j.yaw)));
        assert.ok(dyaw < 0.01, `actor ${i} at t=${snap.simTime}s yaw GPU=${g.yaw.toFixed(3)} vs JS=${j.yaw.toFixed(3)}`);
        assert.equal(Math.round(g.drillCode), j.drillCode,
          `actor ${i} at t=${snap.simTime}s drillCode GPU=${g.drillCode} vs JS=${j.drillCode}`);
      }
    }
  } finally {
    await page.close();
  }
});
