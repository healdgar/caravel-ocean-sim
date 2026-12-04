// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assignHarborBerthsAndQueue,
  buildTradeVesselRoutes,
  buildWaterfrontObstacleGrid,
  createTradeVessels,
  createVesselAutopilotState,
  queryWaterfrontObstacle,
  sampleTradeVesselState,
  stepTradeVesselAutopilot,
  tradeVesselSeparationAsks,
} from '../js/trade-vessels.js';

function createMockTradeEnv() {
  globalThis.GPUBufferUsage = {
    VERTEX: 0x0020, INDEX: 0x0010, UNIFORM: 0x0040, STORAGE: 0x0080,
    COPY_DST: 0x0008, COPY_SRC: 0x0004, INDIRECT: 0x0100, MAP_READ: 0x0001,
  };
  globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  globalThis.GPUTextureUsage = { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };
  const makeBuffer = ({ size = 256, usage = 0, label = '' } = {}) => ({
    size, usage, label, destroy() {},
  });
  const mockDevice = {
    limits: { maxStorageBufferBindingSize: 256 * 1024 * 1024, maxBufferSize: 256 * 1024 * 1024 },
    createBuffer: makeBuffer,
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createSampler: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createBindGroup: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createShaderModule: () => ({}),
    createCommandEncoder: () => ({
      copyBufferToBuffer() {},
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
      finish: () => ({}),
    }),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {}, onSubmittedWorkDone: () => Promise.resolve() },
  };
  const mockResources = Array.from({ length: 24 }, (_, i) => [i, { buffer: makeBuffer({ size: 64 }) }]);
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const fetchAsset = async (url) => {
    const abs = path.join(root, url);
    const bytes = await fs.readFile(abs);
    return new Response(bytes, { status: 200 });
  };
  return { mockDevice, mockResources, fetchAsset };
}

test('zero-headway vessels never spin in place (open water, blocked harbor, docked swaps, stopped river barges)', () => {
  // 1. Open-water sailing vessel at speed = 0 in dead calm with target 90° abeam: yaw stays strictly unchanged.
  const route = {
    id: 'ship:calm',
    mode: 'sea',
    phase: 'in',
    pts: [{ x: 0, y: 0, z: 0, acc: 0 }, { x: 200, y: 0, z: 0, acc: 200 }],
    totalLen: 200,
    phaseOffset: 0.1,
  };
  const aiCalm = createVesselAutopilotState(route, 2, { x: 0, y: 0, z: 0, yaw: 0, speed: 0, motion: 0, dist: 0 }, 0);
  aiCalm.speed = 0;
  aiCalm.yawRate = 0;
  for (let i = 0; i < 40; i++) {
    stepTradeVesselAutopilot(aiCalm, route, 2, { dt: 0.25, elapsedSec: i * 0.25, windVec: [0, 0], length: 28, beam: 7.5 });
  }
  assert.equal(aiCalm.yaw, 0, `stationary open-water vessel must have 0 yaw change (yaw=${aiCalm.yaw})`);
  assert.equal(aiCalm.yawRate, 0, 'stationary open-water vessel must have 0 yawRate');

  // 2. Blocked harbor vessel (`approaching`) at speed = 0 with a peer blocking dead ahead: zero spin in place.
  const harborRoute = {
    id: 'ship:blocked-harbor',
    mode: 'sea',
    phase: 'in',
    berth: { key: 'berth:0', x: 100, y: 0, z: -100, rot: 0.8, shore: true },
    pts: [{ x: 0, y: 0, z: 100, acc: 0 }, { x: 0, y: 0, z: 0, acc: 100 }],
    totalLen: 100,
    phaseOffset: 0.2,
  };
  const aiBlocked = createVesselAutopilotState(harborRoute, 0, { x: 0, y: 0, z: 22, yaw: 0, speed: 0, motion: 0, dist: 78 }, 0);
  aiBlocked.state = 'approaching';
  aiBlocked.dockTarget = harborRoute.berth;
  aiBlocked.speed = 0;
  aiBlocked.yawRate = 0;
  const blocker = [{ id: 'ship:ahead', x: 0, z: 0, yaw: 0, speed: 0, vx: 0, vz: 0, length: 20, beam: 5.5 }];
  for (let i = 0; i < 40; i++) {
    stepTradeVesselAutopilot(aiBlocked, harborRoute, 0, {
      dt: 0.25, elapsedSec: i * 0.25, windVec: [8, 0], avoidTargets: blocker, length: 18, beam: 5.0,
    });
  }
  assert.equal(aiBlocked.speed, 0, 'blocked harbor vessel stays stopped');
  assert.equal(aiBlocked.yaw, 0, `blocked stationary harbor vessel must not pivot in place (yaw=${aiBlocked.yaw})`);

  // 3. Docked vessel reassigned to a different berth transitions to `approaching` instead of spinning in place.
  const b0 = { key: 'berth:0', x: 0, y: 0, z: 0, rot: 0, shore: true };
  const b1 = { key: 'berth:1', x: 10, y: 0, z: 0, rot: 1.4, shore: true }; // within 12 m but moved & rotated
  const b2 = { key: 'berth:2', x: 65, y: 0, z: 0, rot: 1.4, shore: true };
  const dockRoute = { id: 'ship:docked', shipId: 7, mode: 'sea', phase: 'dock', berth: b0, portBerths: [b0, b2], pts: null, totalLen: 0 };
  const dockAi = createVesselAutopilotState(dockRoute, 1, { x: 0, y: 0, z: 0, yaw: 0, speed: 0, motion: 0 }, 0);
  const fleet = [{ route: dockRoute, ai: dockAi, boat: { id: 'ship:docked', x: 0, z: 0, yaw: 0, length: 18, beam: 5, damage: { sunk: false } } }];
  // Player occupies berth:0 -> docked ship reassigned to berth:2 must switch to `approaching`, never spin as `docked`.
  assignHarborBerthsAndQueue(fleet, { dt: 0.1, elapsedSec: 1, avoidVessels: [{ id: 'player', x: 1, z: 1, length: 18 }] });
  assert.equal(dockAi.state, 'approaching', 'displaced docked ship transitions to approaching rather than spinning moored');

  // Also verify a `docked` vessel with large heading mismatch does NOT rotate in place at 0.25 rad/s.
  const mooredAi = createVesselAutopilotState(dockRoute, 1, { x: 0, y: 0, z: 0, yaw: 0, speed: 0, motion: 0 }, 0);
  mooredAi.dockTarget = b1; // rot = 1.4 rad mismatch
  for (let i = 0; i < 20; i++) {
    stepTradeVesselAutopilot(mooredAi, dockRoute, 1, { dt: 0.25, elapsedSec: i * 0.25, windVec: [8, 0] });
  }
  assert.equal(mooredAi.yaw, 0, `moored ship must not rotate in place on large berth angle mismatch (yaw=${mooredAi.yaw})`);

  // 4. Stopped river barge behind a lead barge must NOT rotate in place at 0.28 rad/s.
  const riverRoute = {
    id: 'river:barge-stop',
    mode: 'river',
    phase: 'shuttle',
    archetype: 4,
    pts: [
      { x: 0, y: 1, z: 0, hw: 8, depth: 2, vx: 0, vz: -0.5, acc: 0 },
      { x: 0, y: 1, z: -120, hw: 8, depth: 2, vx: 0, vz: -0.5, acc: 120 },
    ],
    totalLen: 120,
    phaseOffset: 0,
  };
  const bargeAi = createVesselAutopilotState(riverRoute, 4, { x: 2.2, y: 1, z: -20, yaw: 1.1, speed: 0, motion: 0, dist: 20 }, 0);
  bargeAi.routeS = 20;
  bargeAi.laneLat = 2.2;
  bargeAi.speed = 0;
  bargeAi.yaw = 1.1; // misaligned to trigger turn demand if zero-speed gating were broken
  bargeAi.yawRate = 0;
  const leadBarge = [{ id: 'river:lead', x: 2.2, z: -34, yaw: 0, speed: 0, length: 12, beam: 2.4 }];
  for (let i = 0; i < 30; i++) {
    stepTradeVesselAutopilot(bargeAi, riverRoute, 4, {
      dt: 0.25, elapsedSec: i * 0.25, avoidTargets: leadBarge, length: 12, beam: 2.4,
    });
  }
  assert.ok(Math.abs(bargeAi.yaw - 1.1) < 1e-6, `stopped river barge must not spin in place (yaw=${bargeAi.yaw})`);
});

test('harbor states make steady headway into headwinds without stalling dead-in-irons', () => {
  for (const state of ['approaching', 'waiting_berth', 'departing']) {
    const route = {
      id: `ship:hw-${state}`,
      mode: 'sea',
      phase: state === 'departing' ? 'out' : 'in',
      berth: { key: 'berth:0', x: 0, y: 0, z: state === 'departing' ? 200 : 0, rot: 0, shore: true },
      pts: [{ x: 0, y: 0, z: 240, acc: 0 }, { x: 0, y: 0, z: 80, acc: 160 }],
      totalLen: 160,
      phaseOffset: 0.05,
    };
    const startZ = state === 'departing' ? 200 : 120;
    const ai = createVesselAutopilotState(route, 2, { x: 0, y: 0, z: startZ, yaw: 0, speed: 0, motion: 0, dist: 120 }, 0);
    ai.state = state;
    ai.dockTarget = state === 'approaching' ? route.berth : null;
    ai.speed = 0;
    ai.sailSet = 0.05;
    // Wind blows straight South (+Z) while target for approaching/departing is North (-Z): dead in irons at yaw = 0!
    stepTradeVesselAutopilot(ai, route, 2, { dt: 0.25, elapsedSec: 0.25, windVec: [0, 8], length: 28, beam: 7.5 });
    assert.equal(ai.yaw, 0, `${state} starts moving forward before turning (step 1 at speed=0 has 0 yaw)`);
    for (let i = 1; i < 120; i++) {
      stepTradeVesselAutopilot(ai, route, 2, { dt: 0.25, elapsedSec: (i + 1) * 0.25, windVec: [0, 8], length: 28, beam: 7.5 });
    }
    assert.ok(ai.speed >= 0.50, `${state} maintains harbor warp/oar headway into headwind (speed=${ai.speed.toFixed(2)})`);
    assert.ok(Math.hypot(ai.x, ai.z - startZ) > 8.0, `${state} makes real headway instead of stalling in irons`);
  }
});

test('broadside T-bone triggers full stop (never 0.35 m/s creep) and multi-neighbor COLREG uses dominant threat', () => {
  // 1. Broadside 30 m x 8 m carrack sitting perpendicular across our bow at z = 0, centered at x = +11 (spanning x in [-4, +26]).
  const route = {
    id: 'ship:bow-approach',
    mode: 'sea',
    phase: 'in',
    pts: [{ x: 0, y: 0, z: 120, acc: 0 }, { x: 0, y: 0, z: -120, acc: 240 }],
    totalLen: 240,
    phaseOffset: 0.1,
  };
  const ai = createVesselAutopilotState(route, 0, { x: 0, y: 0, z: 32, yaw: 0, speed: 3.0, motion: 1, dist: 88 }, 0);
  ai.wpIndex = 1;
  const broadsideCarrack = [{
    id: 'ship:broadside', x: 11, z: 0, yaw: -Math.PI * 0.5, speed: 0, vx: 0, vz: 0, length: 30, beam: 8.0,
  }];
  for (let i = 0; i < 40; i++) {
    stepTradeVesselAutopilot(ai, route, 0, {
      dt: 0.25, elapsedSec: i * 0.25, windVec: [8, 0], avoidTargets: broadsideCarrack, length: 20, beam: 5.5,
    });
  }
  assert.ok(ai.speed < 0.05, `ship comes to a complete stop before broadside T-bone (speed=${ai.speed.toFixed(3)})`);
  // Broadside carrack extends to z = +4 (half-beam = 4 m), own half-length = 10 m -> center z must stay > 14 m!
  assert.ok(ai.z > 14.5, `ship stops cleanly clear of broadside hull without clipping (z=${ai.z.toFixed(2)})`);

  // 2. Dominant-threat multi-neighbor resolution: closer starboard threat overrides weaker port threat instead of canceling.
  const aiCluster = createVesselAutopilotState(route, 0, { x: 0, y: 0, z: 60, yaw: 0, speed: 3.2, motion: 1, dist: 60 }, 0);
  aiCluster.wpIndex = 1;
  const flankingPeers = [
    { id: 'ship:port-far', x: -26, z: 12, yaw: 0, speed: 0, vx: 0, vz: 0, length: 18, beam: 5.0 },
    { id: 'ship:stbd-near', x: 18, z: 18, yaw: 0, speed: 0, vx: 0, vz: 0, length: 22, beam: 6.0 },
  ];
  let peakPortYaw = 0;
  let peakPortRudder = 0;
  let minPortX = 0;
  let minPeerSep = Infinity;
  for (let i = 0; i < 40; i++) {
    stepTradeVesselAutopilot(aiCluster, route, 0, {
      dt: 0.25, elapsedSec: i * 0.25, windVec: [0, -8], avoidTargets: flankingPeers, length: 18, beam: 5.0,
    });
    if (aiCluster.yaw < peakPortYaw) peakPortYaw = aiCluster.yaw;
    if (aiCluster.rudder < peakPortRudder) peakPortRudder = aiCluster.rudder;
    if (aiCluster.x < minPortX) minPortX = aiCluster.x;
    for (const p of flankingPeers) {
      minPeerSep = Math.min(minPeerSep, Math.hypot(aiCluster.x - p.x, aiCluster.z - p.z));
    }
  }
  assert.ok(peakPortRudder < -0.5, `closer starboard threat commands decisive port rudder instead of canceling (peakPortRudder=${peakPortRudder.toFixed(3)})`);
  assert.ok(peakPortYaw < -0.10, `closer starboard threat drives decisive port turn instead of canceling to zero (peakPortYaw=${peakPortYaw.toFixed(3)})`);
  assert.ok(minPortX < -1.0, `ship steers measurably to port away from dominant starboard peer before clearing gap (minPortX=${minPortX.toFixed(2)})`);
  assert.ok(minPeerSep > 18, `ship clears both flanking peers safely (minPeerSep=${minPeerSep.toFixed(2)})`);
});

test('docking within 4.5 m halts for blocking player/peer hull and separation includes player ship', () => {
  // 1. Docking <= 4.5 m must NOT bypass avoidance and warp through a blocking player vessel!
  const berth = { key: 'berth:0', x: 0, y: 0, z: 0, rot: 0, shore: true };
  const route = { id: 'ship:docking', mode: 'sea', phase: 'dock', berth, pts: null, totalLen: 0 };
  const ai = createVesselAutopilotState(route, 0, { x: 0, y: 0, z: 3.2, yaw: 0, speed: 0.5, motion: 0.2 }, 0);
  ai.state = 'docking';
  ai.dockTarget = berth;
  const playerAtBerth = [{ id: 'player', x: 0, z: 0, yaw: 0, speed: 0, vx: 0, vz: 0, length: 18, beam: 5.0 }];
  for (let i = 0; i < 12; i++) {
    stepTradeVesselAutopilot(ai, route, 0, {
      dt: 0.25, elapsedSec: i * 0.25, windVec: [8, 0], avoidTargets: playerAtBerth, length: 18, beam: 5.0,
    });
  }
  assert.equal(ai.speed, 0, 'docking vessel halts cleanly when player blocks the slip');
  assert.ok(ai.z >= 3.19, `docking vessel does not warp into blocking player hull (z=${ai.z.toFixed(2)})`);
  assert.equal(ai.state, 'docking', 'blocked docking vessel does not falsely claim docked on top of player');

  // 2. tradeVesselSeparationAsks includes `avoidVessels` (player ship) even with 1 trade vessel.
  const tradeFleet = [{
    route: { id: 'ship:solo', mode: 'sea' },
    ai: { state: 'approaching', x: 10, z: 0 },
    boat: { length: 20, damage: { sunk: false } },
  }];
  const player = [{ id: 'player', x: 100, z: 200, length: 20 }]; // in world coords with worldOffset (100, 200) -> local (0, 0)
  const sep = tradeVesselSeparationAsks(tradeFleet, 0.5, player, 100, 200);
  assert.ok(sep.askX[0] > 4.0, `trade vessel pushed cleanly away from player along +X (askX=${sep.askX[0].toFixed(2)})`);
  assert.ok(Math.abs(sep.askZ[0]) < 1e-6, 'orthogonal separation axis remains zero');
});

test('port.waterfront berth discovery, length-aware deduplication, and seawall full-stop priority over COLREG', () => {
  // 1. port.waterfront piers and quays seed real harbor berths while port.works forts are ignored.
  const waterfront = [
    { kind: 'quay', x: -100, y: 0, z: 0, yaw: 0, width: 64, length: 10, deck: 2.0, arches: false },
    { kind: 'quay', x: 100, y: 0, z: 0, yaw: 0, width: 64, length: 10, deck: 2.0, arches: false },
    { kind: 'pier', x: -60, y: 0, z: -20, yaw: 0, width: 6, length: 30, deck: 1.8 },
    { kind: 'pier', x: 80, y: 0, z: -20, yaw: 0, width: 6, length: 30, deck: 1.8 },
  ];
  const wfGrid = buildWaterfrontObstacleGrid(waterfront, 0, 0, 0, 0);
  assert.ok(wfGrid && wfGrid.count === 4, 'waterfront spatial grid indexes all 4 masonry OBBs');

  // Exact signed distance & outward normal test right seaward of the quay face (`z = -5` is seaward edge).
  const hitFace = queryWaterfrontObstacle(wfGrid, -100, -7, 4.0);
  assert.equal(hitFace.hit, true, 'query within margin seaward of quay face hits');
  assert.ok(Math.abs(hitFace.dist - 2.0) < 1e-3, `exact distance to quay face is 2.0 m (got ${hitFace.dist})`);
  assert.ok(hitFace.nz < -0.99, `outward normal points seaward -Z (nz=${hitFace.nz})`);
  const hitClear = queryWaterfrontObstacle(wfGrid, -100, -30, 4.0);
  assert.equal(hitClear.hit, false, 'open water 25 m off quay face is clear');

  // Berth discovery via buildTradeVesselRoutes reads `port.waterfront`, never `port.works` forts.
  const port = {
    waterfront,
    works: [{ kind: 'fort', x: 0, z: 50, yaw: 0, width: 40, length: 40 }],
  };
  const routes = buildTradeVesselRoutes(
    {
      day: 1,
      ships: [
        { id: 1, kind: 'carrack', phase: 'in', t0: 0, t1: 2, points: [0, -300, 0, -120] },
        { id: 2, kind: 'carrack', phase: 'dock', t0: 0, t1: 2, berth: { x: -60, z: -30, rot: 0, shore: true } },
        { id: 3, kind: 'carrack', phase: 'dock', t0: 0, t1: 2, berth: { x: -60, z: -30, rot: 0, shore: true } },
      ],
      list: [],
    },
    { x: 0, z: 0 },
    { port, terrain: { height: (_wx, wz) => (wz > 0 ? 3.0 : -8.0) } },
  );
  const ship1 = routes.find((r) => r.id === 'ship:1');
  const dock2 = routes.find((r) => r.id === 'ship:2');
  const dock3 = routes.find((r) => r.id === 'ship:3');
  assert.ok(ship1 && ship1.portBerths.length >= 2, `port.waterfront seeds multiple real harbor berths (found ${ship1?.portBerths?.length})`);
  for (const b of ship1.portBerths) {
    assert.equal(queryWaterfrontObstacle(wfGrid, b.x, b.z, 4.0).hit, false, `berth ${b.key} lies clear of stone masonry`);
  }
  for (let i = 0; i < ship1.portBerths.length; i++) {
    for (let j = i + 1; j < ship1.portBerths.length; j++) {
      const d = Math.hypot(ship1.portBerths[i].x - ship1.portBerths[j].x, ship1.portBerths[i].z - ship1.portBerths[j].z);
      assert.ok(d >= 47.9, `waterfront berths are deduplicated >= 48 m apart (got ${d.toFixed(1)} m)`);
    }
  }
  // Two carracks (`length ~ 30 m`) requesting the same berth must separate by >= (L1 + L2) * 1.1 (~66 m)!
  assert.ok(dock2 && dock3, 'both docked carracks resolve to safe berths');
  const carrackSep = Math.hypot(dock2.berth.x - dock3.berth.x, dock2.berth.z - dock3.berth.z);
  assert.ok(carrackSep >= 58, `large docked carracks respect length-scaled berth spacing (sep=${carrackSep.toFixed(1)} m)`);

  // 2. Seawall lookahead brakes to full stop and overrides opposing COLREG turn before masonry impact!
  const seawall = [{ kind: 'quay', x: 0, y: 0, z: 0, yaw: 0, width: 140, length: 12, deck: 2.5, arches: false }];
  const wallGrid = buildWaterfrontObstacleGrid(seawall, 0, 0, 0, 0);
  // Ship at z = -22 heading South (+Z, yaw = Math.PI) straight at stone seawall at z = -6,
  // with a peer on port side trying to trigger a starboard COLREG turn while seawall demands immediate halt/evasion.
  const wallRoute = {
    id: 'ship:wall-test',
    mode: 'sea',
    phase: 'in',
    pts: [{ x: 0, y: 0, z: -100, acc: 0 }, { x: 0, y: 0, z: 40, acc: 140 }],
    totalLen: 140,
    phaseOffset: 0.2,
  };
  const aiWall = createVesselAutopilotState(wallRoute, 0, { x: 0, y: 0, z: -24, yaw: Math.PI, speed: 3.2, motion: 1, dist: 76 }, 0);
  aiWall.wpIndex = 1;
  let minWallDist = Infinity;
  for (let i = 0; i < 40; i++) {
    stepTradeVesselAutopilot(aiWall, wallRoute, 0, {
      dt: 0.25,
      elapsedSec: i * 0.25,
      windVec: [0, 8], // tailwind pushing straight toward the seawall!
      waterfrontGrid: wallGrid,
      bedAt: (_wx, wz) => (wz >= -4 ? 2.0 : -8.0),
      length: 18,
      beam: 5.0,
    });
    const q = queryWaterfrontObstacle(wallGrid, aiWall.x, aiWall.z, 30);
    if (q.dist < minWallDist) minWallDist = q.dist;
  }
  assert.ok(minWallDist > 0.5, `ship never penetrates stone seawall masonry (minWallDist=${minWallDist.toFixed(2)} m)`);

  // 3. Shore/seawall turn priority strictly beats an opposing COLREG peer turn.
  const aiPrio = createVesselAutopilotState(wallRoute, 0, { x: 0, y: 0, z: -28, yaw: Math.PI - 0.35, speed: 2.8, motion: 1, dist: 72 }, 0);
  aiPrio.wpIndex = 1;
  // Seawall lies to starboard-ahead (`z = -6`, outward normal `-Z`, which has negative starboard dot at `yaw = pi - 0.35` -> turn PORT `-1`).
  // Put a peer to port (`x = 18, z = -34`, at `yaw = pi - 0.35`, port is `+X`!) so COLREG wants to turn STARBOARD (`+1`, into the seawall!).
  const seawardPeer = [{ id: 'ship:seaward', x: 20, z: -32, yaw: 0, speed: 0, vx: 0, vz: 0, length: 18, beam: 5.0 }];
  stepTradeVesselAutopilot(aiPrio, wallRoute, 0, {
    dt: 0.25,
    elapsedSec: 0.25,
    windVec: [8, 0],
    waterfrontGrid: wallGrid,
    avoidTargets: seawardPeer,
    length: 18,
    beam: 5.0,
  });
  assert.ok(aiPrio.rudder < 0, `seawall-repelling port rudder strictly overrides COLREG starboard turn into masonry (rudder=${aiPrio.rudder.toFixed(3)})`);
});

test('createTradeVessels syncs live boat.vx/vz/speed every step for CPA and initializes displaced waiting spawns underway', async (t) => {
  const env = createMockTradeEnv();
  const tv = await createTradeVessels({
    device: env.mockDevice,
    shader: async () => ({}),
    computePipe: async () => ({ getBindGroupLayout: () => ({}) }),
    resources: env.mockResources,
    fetchAsset: env.fetchAsset,
  });
  t.after(() => tv.destroy());

  const origin = { x: 0, z: 0 };
  const waterfront = [
    { kind: 'quay', x: 0, y: 0, z: 40, yaw: 0, width: 120, length: 10, deck: 2.0, arches: false },
  ];
  const port = { waterfront };
  const terrain = { port, height: (_x, z) => (z >= 35 ? 2.5 : -9.0) };

  // 1. Moving vessel updates live `boat.vx / boat.vz / boat.speed` every simulation step (never stuck at spawn values).
  tv.setTraffic({
    day: 1,
    ships: [
      { id: 101, kind: 'cog', phase: 'in', t0: 0, t1: 2, points: [-120, -240, 0, -240, 0, -420] },
    ],
    list: [],
  }, origin, [], [], { port, terrain });

  const boat0 = tv.getTargetVessels().find((b) => b.id === 'ship:101');
  assert.ok(boat0, 'ship:101 target boat exists');
  const spawnVx = boat0.vx;
  const spawnSpeed = boat0.speed;

  let simTime = 0;
  for (let i = 0; i < 32; i++) {
    simTime += 0.25;
    // Light breeze reduces speed from spawn cruise while ship also curves northward — proving live boat.vx/vz/speed sync.
    tv.stepSimulation(0.25, simTime, { windVec: [0, 3.0], storm: false }, terrain);
  }
  const loc = tv.locate().find((v) => v.id === 'ship:101');
  const liveBoat = tv.getTargetVessels().find((b) => b.id === 'ship:101');
  assert.ok(Math.abs(liveBoat.speed - loc.speed) < 1e-4, `boat.speed stays synced with live ai.speed (${liveBoat.speed} vs ${loc.speed})`);
  assert.ok(Math.hypot(liveBoat.vx, liveBoat.vz) > 0.5, `live boat.vx/vz reflect underway motion (${liveBoat.vx.toFixed(2)}, ${liveBoat.vz.toFixed(2)})`);
  assert.ok(
    Math.abs(liveBoat.speed - spawnSpeed) > 0.2 || Math.abs(liveBoat.vx - spawnVx) > 0.2,
    `boat velocity updates dynamically instead of staying frozen at spawn (spawn=${spawnSpeed.toFixed(2)} -> live=${liveBoat.speed.toFixed(2)})`,
  );

  // 2. Displaced spawn when player already occupies the only dock berth initializes underway in `waiting_berth`.
  tv.stepSimulation(0.25, simTime + 0.25, { windVec: [8, 0], storm: false, avoidVessels: [{ id: 'player', x: 0, z: -20, length: 20, beam: 5 }] }, { height: () => -9.0 });
  tv.setTraffic({
    day: 2,
    ships: [
      { id: 202, kind: 'cog', phase: 'dock', t0: 0, t1: 2, berth: { x: 0, z: -20, rot: 0, shore: true }, portBerths: [{ x: 0, z: -20, rot: 0, shore: true }], points: [0, -240, 0, -40] },
    ],
    list: [],
  }, origin, [], [], { port: {}, terrain: { height: () => -9.0 } });
  const loc202 = tv.locate().find((v) => v.id === 'ship:202');
  assert.ok(loc202, 'displaced ship:202 spawned cleanly');
  assert.equal(loc202.aiState, 'waiting_berth', 'dock spawn blocked by player transitions to waiting_berth');
  assert.ok(loc202.speed >= 0.8, `displaced waiting_berth ship spawns underway with real headway (speed=${loc202.speed.toFixed(2)})`);
  assert.ok(loc202.sailSet >= 0.20, `displaced waiting_berth ship spawns with working canvas (sailSet=${loc202.sailSet.toFixed(2)})`);
  assert.ok(Math.hypot(loc202.x, loc202.z + 20) >= 40, 'displaced ship clears player hull at spawn');
});

test('same-route same-day phase:"caravan" river barges preserve convoy stagger, never stack at 0.00 m, and maintain >= 25 m separation', async (t) => {
  // 1. Long river reach with 10 same-route, same-day (`rawShare` in [0, 1]) cargo barges.
  const riverReaches = [{
    seaConnected: true,
    stations: Array.from({ length: 120 }, (_, i) => ({
      wx: i * 10, wz: 0, hw: 14, wy: 0.5, depth: 2.4, vx: 0.6, vz: 0,
    })),
  }];
  const sharedPoints = [20, 0, 300, 0, 600, 0, 900, 0, 1140, 0];
  const caravanList = Array.from({ length: 10 }, (_, k) => ({
    key: `cargo:5:${758 + k}`,
    mode: 'river',
    good: 'grain',
    qty: 6,
    depart: 356,
    arrive: 362,
    phaseOffset: 0.25, // identical input phaseOffset + identical depart/arrive (worst-case stacking trigger!)
    points: sharedPoints,
  }));

  // sampleTradeVesselState at boardDay = 359 (rawShare = 0.5 inside [0, 1]) MUST preserve longitudinal convoy stagger!
  const routes = buildTradeVesselRoutes({ day: 359, list: caravanList }, { x: 0, z: 0 }, { riverReaches, bridges: [] });
  assert.equal(routes.length, 10, 'all 10 same-route river cargo caravans routed');
  const sampled = routes.map((r) => sampleTradeVesselState(r, 359, 0, 0));
  for (let i = 0; i < sampled.length; i++) {
    for (let j = i + 1; j < sampled.length; j++) {
      const d = Math.hypot(sampled[i].x - sampled[j].x, sampled[i].z - sampled[j].z);
      assert.ok(d >= 25, `sampled convoy pair (${routes[i].id}, ${routes[j].id}) maintains >= 25 m separation (got ${d.toFixed(2)} m)`);
    }
  }

  // 2. Live createTradeVessels + setTraffic + 40 underway autopilot steps: zero 0.00 m stacks and >= 25 m separation!
  const env = createMockTradeEnv();
  const tv = await createTradeVessels({
    device: env.mockDevice,
    shader: async () => ({}),
    computePipe: async () => ({ getBindGroupLayout: () => ({}) }),
    resources: env.mockResources,
    fetchAsset: env.fetchAsset,
  });
  t.after(() => tv.destroy());

  tv.setTraffic({ day: 359, list: caravanList }, { x: 0, z: 0 }, riverReaches, [], { bridges: [] });
  const checkSeparation = (label) => {
    const boats = tv.getTargetVessels().filter((b) => b.archetype === 4);
    assert.equal(boats.length, 10);
    for (let i = 0; i < boats.length; i++) {
      for (let j = i + 1; j < boats.length; j++) {
        const d = Math.hypot(boats[i].x - boats[j].x, boats[i].z - boats[j].z);
        assert.ok(d >= 25, `${label}: river barges (${boats[i].id}, ${boats[j].id}) must stay >= 25 m apart (got ${d.toFixed(2)} m)`);
      }
    }
  };
  checkSeparation('spawn');
  for (let s = 1; s <= 40; s++) {
    tv.stepSimulation(0.25, s * 0.25, { windVec: [8, 0], storm: false }, null);
  }
  checkSeparation('underway 10 s');

  // 3. Even if two same-reach barges are forcibly initialized at exact d = 0.00 m, stepTradeVesselAutopilot's
  // deterministic river headway tie-breaker separates them cleanly into single file >= 25 m apart.
  const pts = [
    { x: 0, y: 1, z: 0, hw: 10, depth: 2.2, vx: 0.5, vz: 0, acc: 0 },
    { x: 400, y: 1, z: 0, hw: 10, depth: 2.2, vx: 0.5, vz: 0, acc: 400 },
  ];
  const rA = { id: 'caravan:cargo:8:601', mode: 'river', phase: 'caravan', archetype: 4, scale: 1, pts, totalLen: 400, phaseOffset: 0 };
  const rB = { id: 'caravan:cargo:8:602', mode: 'river', phase: 'caravan', archetype: 4, scale: 1, pts, totalLen: 400, phaseOffset: 0 };
  const aiA = createVesselAutopilotState(rA, 4, { x: 40, y: 1, z: 0, yaw: Math.PI * 0.5, speed: 1.4, motion: 1, dist: 40 }, 0);
  const aiB = createVesselAutopilotState(rB, 4, { x: 40, y: 1, z: 0, yaw: Math.PI * 0.5, speed: 1.4, motion: 1, dist: 40 }, 0);
  aiA.routeS = 40;
  aiB.routeS = 40;
  for (let step = 0; step < 120; step++) {
    const targets = [
      { id: rA.id, x: aiA.x, z: aiA.z, yaw: aiA.yaw, speed: aiA.speed, length: 13, beam: 3.0 },
      { id: rB.id, x: aiB.x, z: aiB.z, yaw: aiB.yaw, speed: aiB.speed, length: 13, beam: 3.0 },
    ];
    stepTradeVesselAutopilot(aiA, rA, 4, { dt: 0.25, elapsedSec: step * 0.25, avoidTargets: targets, length: 13, beam: 3.0 });
    stepTradeVesselAutopilot(aiB, rB, 4, { dt: 0.25, elapsedSec: step * 0.25, avoidTargets: targets, length: 13, beam: 3.0 });
  }
  const finalSep = Math.hypot(aiA.x - aiB.x, aiB.z - aiA.z);
  assert.ok(finalSep >= 25, `forcibly coincided barges break 0.00 m stack and open >= 25 m headway (got ${finalSep.toFixed(2)} m)`);
});

test('sea caravan speed is capped to physical hullMax (never 20-30 knot speed spikes)', async () => {
  const { sampleTradeVesselState } = await import('../js/trade-vessels.js');
  const longRoute = {
    id: 'caravan:cargo:5:736',
    mode: 'sea',
    phase: 'caravan',
    archetype: 0,
    scale: 1,
    depart: 100,
    arrive: 101,
    pts: [
      { x: 0, y: 0, z: 0, acc: 0 },
      { x: 0, y: 0, z: -20000, acc: 20000 },
    ],
    totalLen: 20000,
    phaseOffset: 0,
  };
  const s = sampleTradeVesselState(longRoute, 100.5, 1 / 45, 0);
  assert.ok(s.speed > 0 && s.speed <= 6.5, `sea caravan speed must stay physically bounded by hullMax (got ${s.speed.toFixed(2)} m/s)`);
});

test('grounded NPC trade vessel backs off shoal into deeper water without spinning at zero speed', () => {
  // Shoal ridge at x < 5 (bed = -0.8 m); deep water at x > 18 (bed = -12 m).
  const bedAt = (x) => (x < 5 ? -0.8 : x > 18 ? -12 : -0.8 - ((x - 5) / 13) * 11.2);
  const route = {
    id: 'ship:grounded-test',
    mode: 'sea',
    phase: 'in',
    archetype: 2,
    scale: 1,
    pts: [
      { x: 0, y: 0, z: 0, acc: 0 },
      { x: 80, y: 0, z: 0, acc: 80 },
    ],
    totalLen: 80,
    phaseOffset: 0,
  };
  const ai = createVesselAutopilotState(route, 2, { x: 4, y: 0, z: 0, yaw: -Math.PI * 0.5, speed: 0, motion: 0, dist: 0 }, 0);
  ai.recoveringGround = true;
  ai.hazardStallSec = 3.5;
  for (let i = 0; i < 60; i++) {
    stepTradeVesselAutopilot(ai, route, 2, {
      dt: 0.25,
      elapsedSec: i * 0.25,
      windVec: [0, 5],
      bedHeightAt: bedAt,
      draft: 2.2,
      length: 22,
      beam: 6.5,
      aground: bedAt(ai.x) > -2.5,
    });
  }
  assert.ok(ai.x > 8 && bedAt(ai.x) < -2.8, `grounded vessel should kedge/back off shoal into deeper water (x=${ai.x.toFixed(1)}, bed=${bedAt(ai.x).toFixed(2)})`);
});

test('vesselHydroStateBuffer uses 64-byte stride (zero cross-slot sky launch/drop corruption) and preserves anchored roadstead berths', async (t) => {
  const env = createMockTradeEnv();
  const hydroWrites = [];
  let hydroBuf = null;
  const origCreate = env.mockDevice.createBuffer.bind(env.mockDevice);
  env.mockDevice.createBuffer = (desc) => {
    const b = origCreate(desc);
    if (desc?.label === 'trade vessel hydro state') hydroBuf = b;
    return b;
  };
  const origWrite = env.mockDevice.queue.writeBuffer.bind(env.mockDevice.queue);
  env.mockDevice.queue.writeBuffer = (buf, offset, data, ...rest) => {
    if (buf && buf === hydroBuf) {
      hydroWrites.push({ offset, byteLength: data?.byteLength ?? 0, firstFloat: data?.[0] });
    }
    return origWrite(buf, offset, data, ...rest);
  };

  const tv = await createTradeVessels({
    device: env.mockDevice,
    shader: async () => ({}),
    computePipe: async () => ({ getBindGroupLayout: () => ({}) }),
    resources: env.mockResources,
    fetchAsset: env.fetchAsset,
  });
  t.after(() => tv.destroy());

  const uplandReaches = [{
    seaConnected: false,
    stations: Array.from({ length: 40 }, (_, i) => ({
      wx: 800 + i * 15, wz: 400, hw: 14, wy: 49.5, depth: 2.6, vx: 0.5, vz: 0,
    })),
  }];
  const places = [{ x: 0, z: 0, kind: 'capital', harbor: true }];
  const listA = Array.from({ length: 8 }, (_, k) => ({
    key: `lane:river:1>2:${k}`,
    mode: 'river',
    good: 'grain',
    qty: 12,
    depart: 1,
    arrive: 5,
    points: [820, 400, 1050, 400, 1300, 400],
  }));
  tv.setTraffic({ day: 2, list: listA, ships: [] }, { x: 0, z: 0 }, uplandReaches, places, { bridges: [] });

  assert.ok(hydroWrites.length >= 8, `expected hydro init writes for spawned vessels (got ${hydroWrites.length})`);
  const offsets = new Set();
  for (const w of hydroWrites) {
    assert.equal(w.byteLength, 64, `VesselHydroState init write must be full 64 bytes (got ${w.byteLength})`);
    assert.equal(w.offset % 64, 0, `VesselHydroState byte offset must be 64-byte aligned (got ${w.offset})`);
    assert.ok(!offsets.has(w.offset), `no two newly spawned vessels may write overlapping hydroState offset ${w.offset}`);
    offsets.add(w.offset);
  }

  // Record initial roadstead positions, then push a new docked ship + new traffic rebuild and verify anchored roadsteads never teleport.
  const beforeRoad = new Map(tv.getTargetVessels().filter((b) => String(b.id).startsWith('roadstead:')).map((b) => [b.id, { x: b.x, z: b.z }]));
  assert.ok(beforeRoad.size >= 1, 'at least one anchored roadstead vessel exists');
  tv.stepSimulation(0.25, 2.0, { windVec: [6, 0], storm: false }, null);
  tv.setTraffic({
    day: 3,
    list: [
      ...listA.slice(2),
      { key: 'lane:sea:0>3:0', caravanKeys: ['cargo:0:10', 'cargo:0:11'], mode: 'sea', good: 'wine', qty: 30, depart: 2, arrive: 6, points: [0, -250, 0, -900, 0, -1600] },
    ],
    ships: [{ id: 99, phase: 'dock', arch: 3, berth: { x: [...beforeRoad.values()][0].x + 20, z: [...beforeRoad.values()][0].z + 20 } }],
  }, { x: 0, z: 0 }, uplandReaches, places, { bridges: [] });
  for (let s = 1; s <= 12; s++) tv.stepSimulation(0.25, 2.0 + s * 0.25, { windVec: [6, 0], storm: false }, null);
  for (const b of tv.getTargetVessels()) {
    if (!beforeRoad.has(b.id)) continue;
    const prev = beforeRoad.get(b.id);
    const drift = Math.hypot(b.x - prev.x, b.z - prev.z);
    assert.ok(drift < 3.0, `anchored ${b.id} must stay moored without teleporting on traffic sync (drifted ${drift.toFixed(2)} m)`);
  }
  // Consolidated corridor vessel reports every underlying consignment key in getMaritimeReport().
  const rep = tv.getMaritimeReport();
  const keys = new Set(rep.caravans.map((c) => c.key));
  assert.ok(keys.has('cargo:0:10') && keys.has('cargo:0:11'), 'consolidated corridor vessel reports all underlying caravanKeys');

  // Reversing or reassigning a matched riverBoat's polyline on setTraffic must NEVER teleport the barge!
  tv.setTraffic({
    day: 4,
    riverBoats: [{ id: 4, good: 'grain', qty: 10, depart: 3, arrive: 6, points: [820, 400, 1050, 400, 1300, 400] }],
  }, { x: 0, z: 0 }, uplandReaches, places, { bridges: [] });
  for (let s = 1; s <= 10; s++) tv.stepSimulation(0.25, 6.0 + s * 0.25, { windVec: [4, 0], storm: false }, null);
  const rbBefore = tv.getTargetVessels().find((b) => b.id === 'riverBoat:4');
  assert.ok(rbBefore, 'riverBoat:4 exists');
  const prevX = rbBefore.x, prevZ = rbBefore.z;
  // Send reversed polyline on same reach:
  tv.setTraffic({
    day: 5,
    riverBoats: [{ id: 4, good: 'wine', qty: 14, depart: 4, arrive: 7, points: [1300, 400, 1050, 400, 820, 400] }],
  }, { x: 0, z: 0 }, uplandReaches, places, { bridges: [] });
  tv.stepSimulation(0.25, 9.0, { windVec: [4, 0], storm: false }, null);
  const rbAfter = tv.getTargetVessels().find((b) => b.id === 'riverBoat:4');
  const rbJump = Math.hypot(rbAfter.x - prevX, rbAfter.z - prevZ);
  assert.ok(rbJump < 25, `matched riverBoat:4 must re-project routeS instead of teleporting on reversed polyline (jumped ${rbJump.toFixed(1)} m)`);
});

test('architectural boat-stability contracts: no land-sphere culling of tradeVessels, preserveSnapshot, 64B hydro, corridor consolidation', async () => {
  const fs = await import('node:fs');
  const terrainSrc = fs.readFileSync(new URL('../js/terrain.js', import.meta.url), 'utf8');
  const vesselContSrc = fs.readFileSync(new URL('../js/vessel-continuum.js', import.meta.url), 'utf8');
  const runtimeSrc = fs.readFileSync(new URL('../assets/board/runtime.js', import.meta.url), 'utf8');
  const tradeSrc = fs.readFileSync(new URL('../js/trade-vessels.js', import.meta.url), 'utf8');

  assert.doesNotMatch(terrainSrc, /isSectionVisible\([^)]*\)\s*tradeVessels\.draw/, 'tradeVessels.draw must never be gated by activeRegion land bounding sphere');
  assert.match(terrainSrc, /preserveSnapshot:true/, 'applyUpgradedPack preserves live board traffic snapshot');
  assert.match(terrainSrc, /tradeVessels\?\.setWorldOffset\?\.\(/, 'terrain worldOffset syncs tradeVessels');
  assert.doesNotMatch(tradeSrc, /hydroSlot\s*\*\s*32\b/, 'trade-vessels must never write 64-byte VesselHydroState at 32-byte stride');
  assert.match(vesselContSrc, /continuumRecords\[0u\]/, 'vesselContinuumMask indexes single-instance record 0u, not seed');
  assert.match(runtimeSrc, /lane:\$\{corridorKey\}:/, 'board runtime consolidates sea/river consignments into persistent corridor vessels');
});
